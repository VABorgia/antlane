//! Supplement the administrator's dashboard with observed TCP clients.
//! PIDs, socket endpoints and paths used for matching stay in the service.
use crate::nat_table::{NatKey, NatTable};
use crate::process_tree::ProcessTreeTracker;
use crate::traffic_stats::LocalFlow;
use antlane_common::{EngineStatus, LiveAppLane, LiveLaneOutboundKind as Kind};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::mem::size_of;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::Path;
use windows_sys::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID, MIB_TCP_STATE_ESTAB,
        MIB_TCP_STATE_LISTEN, TCP_TABLE_OWNER_PID_ALL,
    },
    Networking::WinSock::{AF_INET, AF_INET6},
};

type Pair = (SocketAddr, SocketAddr, u32);

fn tcp_rows(family: u16) -> Vec<Pair> {
    let mut buf = vec![0u32; 4096];
    for _ in 0..3 {
        let mut size = (buf.len() * 4) as u32;
        // SAFETY: DWORD aligned buffer with exactly size writable bytes.
        let rc = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut size,
                0,
                family.into(),
                TCP_TABLE_OWNER_PID_ALL,
                0,
            )
        };
        if rc == ERROR_INSUFFICIENT_BUFFER && size <= 32 * 1024 * 1024 {
            buf.resize((size as usize).div_ceil(4) + 256, 0);
            continue;
        }
        if rc != 0 {
            return vec![];
        }
        let mut pairs = Vec::new();
        let mut listeners = HashSet::new();
        let mut collect = |a: IpAddr, b: IpAddr, ap: u32, bp: u32, state: u32, pid: u32| {
            let (ap, bp) = (u16::from_be(ap as u16), u16::from_be(bp as u16));
            if state == MIB_TCP_STATE_LISTEN as u32 {
                listeners.insert((a, ap));
            } else if state == MIB_TCP_STATE_ESTAB as u32 && pid != 0 {
                pairs.push((SocketAddr::new(a, ap), SocketAddr::new(b, bp), pid));
            }
        };
        let rows = &buf[1..];
        let count = buf[0] as usize;
        if family == AF_INET {
            for chunk in rows
                .chunks_exact(size_of::<MIB_TCPROW_OWNER_PID>() / 4)
                .take(count)
            {
                // SAFETY: each chunk is one complete integer-only Windows row.
                let r = unsafe {
                    chunk
                        .as_ptr()
                        .cast::<MIB_TCPROW_OWNER_PID>()
                        .read_unaligned()
                };
                collect(
                    Ipv4Addr::from(r.dwLocalAddr.to_ne_bytes()).into(),
                    Ipv4Addr::from(r.dwRemoteAddr.to_ne_bytes()).into(),
                    r.dwLocalPort,
                    r.dwRemotePort,
                    r.dwState,
                    r.dwOwningPid,
                );
            }
        } else {
            for chunk in rows
                .chunks_exact(size_of::<MIB_TCP6ROW_OWNER_PID>() / 4)
                .take(count)
            {
                // SAFETY: as above, using the IPv6 row layout.
                let r = unsafe {
                    chunk
                        .as_ptr()
                        .cast::<MIB_TCP6ROW_OWNER_PID>()
                        .read_unaligned()
                };
                collect(
                    Ipv6Addr::from(r.ucLocalAddr).to_canonical(),
                    Ipv6Addr::from(r.ucRemoteAddr).to_canonical(),
                    r.dwLocalPort,
                    r.dwRemotePort,
                    r.dwState,
                    r.dwOwningPid,
                );
            }
        }
        // Keep both halves of a loopback pair to verify the Mixed listener.
        // Drop connections accepted on a listening socket, including wildcard
        // listeners, to avoid reporting server sockets as outbound clients.
        pairs.retain(|(a, b, _)| {
            if a.ip().is_loopback() || b.ip().is_loopback() {
                return a.ip().is_loopback() && b.ip().is_loopback();
            }
            let wildcard = if a.is_ipv4() {
                IpAddr::V4(Ipv4Addr::UNSPECIFIED)
            } else {
                IpAddr::V6(Ipv6Addr::UNSPECIFIED)
            };
            !listeners.contains(&(a.ip(), a.port())) && !listeners.contains(&(wildcard, a.port()))
        });
        return pairs;
    }
    vec![]
}

#[derive(Default)]
pub(crate) struct Observations {
    apps: BTreeMap<String, LiveAppLane>,
    external: usize,
}

impl Observations {
    fn record(&mut self, name: &str, kind: Kind) {
        let key = name.to_lowercase();
        let lane = self.apps.entry(key.clone()).or_insert_with(|| LiveAppLane {
            id: format!("observed:{key}"),
            rule_key: "__observed__".into(),
            rule_name: String::new(),
            app_name: name.to_owned(),
            exe_path: String::new(),
            mihomo_target: None,
            kill_switch: false,
            active_connections: 0,
            proxied_connections: Some(0),
            direct_connections: Some(0),
            blocked_connections: Some(0),
            upload_bytes: 0,
            download_bytes: 0,
            outbound: None,
            outbound_kind: Some(Kind::Unknown),
        });
        lane.active_connections += 1;
        match kind {
            Kind::Direct => *lane.direct_connections.get_or_insert(0) += 1,
            Kind::Proxy => *lane.proxied_connections.get_or_insert(0) += 1,
            Kind::Block => *lane.blocked_connections.get_or_insert(0) += 1,
            Kind::Unknown => return,
        }
        // The primary line has one color; the split counts retain every outcome.
        if lane.outbound_kind == Some(Kind::Unknown) || kind == Kind::Proxy {
            lane.outbound_kind = Some(kind);
        }
    }

    pub(crate) fn append_to(self, status: &mut EngineStatus) {
        // Mixed is already included in live_counts. Only add non-relayed sockets.
        if let Some(total) = &mut status.active_connections {
            *total += self.external;
        }
        let mut extra_apps = self.apps.len();
        let mut represented = HashSet::new();
        for lane in &status.live_apps {
            let name = Path::new(&lane.exe_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&lane.app_name)
                .to_lowercase();
            if self.apps.contains_key(&name) && represented.insert(name) {
                extra_apps -= 1;
            }
        }
        if let Some(total) = &mut status.active_apps {
            *total += extra_apps;
        }
        // Keep unruled observations separate from actual rule hits. Otherwise
        // a rule override could change the displayed outcome of unrelated sockets.
        status.live_apps.extend(self.apps.into_values());
    }
}

pub(crate) fn sample(
    core: Option<u32>,
    mixed: Option<u16>,
    mut ports: HashSet<u16>,
    flows: Vec<LocalFlow>,
    nat: &NatTable,
    processes: &ProcessTreeTracker,
) -> Observations {
    let mut rows = tcp_rows(AF_INET);
    rows.extend(tcp_rows(AF_INET6));
    ports.extend(mixed);
    collect(
        core.unwrap_or(0),
        mixed,
        &ports,
        &flows,
        &rows,
        |a, b| {
            let (IpAddr::V4(client_ip), IpAddr::V4(orig_dst_ip)) = (a.ip(), b.ip()) else {
                return false;
            };
            let key = NatKey {
                client_ip,
                client_port: a.port(),
                orig_dst_ip,
            };
            nat.get_rewrite_meta(&key)
                .is_some_and(|meta| meta.orig_dst_port == b.port())
        },
        |pid| {
            let name = processes
                .get_cached_exe_info(pid)
                .map(|(_, name, _)| name)
                .or_else(|| crate::process_tree::query_live_process(pid).map(|p| p.exe_name))?;
            let file = Path::new(&name).file_name()?.to_str()?;
            (!file.eq_ignore_ascii_case("antlane.exe")).then(|| file.to_owned())
        },
    )
}

fn collect(
    core: u32,
    mixed: Option<u16>,
    ports: &HashSet<u16>,
    flows: &[LocalFlow],
    rows: &[Pair],
    mut redirected: impl FnMut(SocketAddr, SocketAddr) -> bool,
    mut resolve: impl FnMut(u32) -> Option<String>,
) -> Observations {
    let mut routes = HashMap::new();
    for flow in flows {
        if let Some(port) = flow.listener.or(mixed) {
            routes
                .entry((flow.source, port))
                .and_modify(|kind| {
                    if *kind != flow.kind {
                        *kind = Kind::Unknown;
                    }
                })
                .or_insert(flow.kind);
        }
    }
    let accepted: HashSet<_> = rows
        .iter()
        .filter(|(a, b, pid)| {
            *pid == core
                && ports.contains(&a.port())
                && a.ip().is_loopback()
                && b.ip().is_loopback()
        })
        .map(|(a, b, _)| (*b, *a))
        .collect();

    let mut result = Observations::default();
    let mut names = HashMap::new();
    for &(a, b, pid) in rows {
        if pid <= 4 || pid == core || pid == std::process::id() {
            continue;
        }
        let local = a.ip().is_loopback() || b.ip().is_loopback();
        let kind = if local {
            if !accepted.contains(&(a, b)) {
                continue;
            }
            routes
                .get(&(a.port(), b.port()))
                .copied()
                .unwrap_or(Kind::Unknown)
        } else {
            // Windows still reports the original destination of a redirected socket.
            if b.ip().is_unspecified() || a.ip() == b.ip() || redirected(a, b) {
                continue;
            }
            Kind::Direct
        };
        let Some(name) = names.entry(pid).or_insert_with(|| resolve(pid)).as_deref() else {
            continue;
        };
        if !local {
            result.external += 1;
        }
        result.record(name, kind);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use antlane_common::UserEngineStatus;

    fn local(port: u16) -> SocketAddr {
        SocketAddr::new(Ipv4Addr::LOCALHOST.into(), port)
    }

    #[test]
    fn keeps_mixed_and_custom_outcomes_separate_and_does_not_guess() {
        let mut rows = Vec::new();
        for port in [7890, 18001] {
            rows.push((local(50001), local(port), 33));
            rows.push((local(port), local(50001), 90));
        }
        let observe = |flows: &[LocalFlow]| {
            collect(
                90,
                Some(7890),
                &HashSet::from([7890, 18001]),
                flows,
                &rows,
                |_, _| false,
                |_| Some("Example.exe".into()),
            )
        };
        let mut flows = vec![
            LocalFlow {
                source: 50001,
                listener: None,
                kind: Kind::Direct,
            },
            LocalFlow {
                source: 50001,
                listener: Some(18001),
                kind: Kind::Proxy,
            },
        ];
        let mut status = EngineStatus::from_user_status(UserEngineStatus::default());
        status.active_connections = Some(2);
        status.active_apps = Some(0);
        observe(&flows).append_to(&mut status);
        assert_eq!(status.active_connections, Some(2));
        assert_eq!(status.active_apps, Some(1));
        let lane = &status.live_apps[0];
        assert_eq!(lane.proxied_connections, Some(1));
        assert_eq!(lane.direct_connections, Some(1));
        flows.push(LocalFlow {
            source: 50001,
            listener: Some(18001),
            kind: Kind::Direct,
        });
        let conflict = observe(&flows);
        let lane = &conflict.apps["example.exe"];
        assert_eq!(lane.active_connections, 2);
        assert_eq!(lane.proxied_connections, Some(0));
        assert_eq!(lane.direct_connections, Some(1));
        assert_eq!(
            observe(&[]).apps["example.exe"].outbound_kind,
            Some(Kind::Unknown)
        );
    }

    #[test]
    fn excludes_redirects_servers_core_and_unrelated_loopback_clients() {
        let remote = |n, p| SocketAddr::new(Ipv4Addr::new(192, 0, 2, n).into(), p);
        let rows = [
            (remote(1, 3000), remote(2, 443), 33),
            (remote(1, 3001), remote(2, 443), 33),
            (remote(1, 3002), remote(2, 443), 90),
            (local(3100), local(7890), 33),
            (local(7890), local(3100), 91),
        ];
        let result = collect(
            90,
            Some(7890),
            &HashSet::from([7890]),
            &[],
            &rows,
            |a, _| a.port() == 3001,
            |pid| {
                assert_eq!(pid, 33);
                Some("Client.exe".into())
            },
        );
        assert_eq!(result.external, 1);
        let mut status = EngineStatus::from_user_status(UserEngineStatus::default());
        status.active_connections = Some(1);
        status.active_apps = Some(1);
        status.live_apps.push(
            serde_json::from_value(serde_json::json!({
                "id":"sample","rule_key":"test","rule_name":"Example","app_name":"CLIENT.EXE",
                "active_connections":1,"proxied_connections":1
            }))
            .unwrap(),
        );
        result.append_to(&mut status);
        assert_eq!(status.active_apps, Some(1));
        assert_eq!(status.active_connections, Some(2));
        assert_eq!(status.live_apps[1].direct_connections, Some(1));
        assert!(status.live_apps[1].exe_path.is_empty());
    }

    #[test]
    fn decodes_real_local_tcp_rows() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let client = std::net::TcpStream::connect(addr).unwrap();
        let (_peer, _) = listener.accept().unwrap();
        let local = client.local_addr().unwrap();
        let pairs = tcp_rows(AF_INET);
        assert!(pairs.contains(&(local, addr, std::process::id())));
        assert!(pairs.contains(&(addr, local, std::process::id())));
    }
}
