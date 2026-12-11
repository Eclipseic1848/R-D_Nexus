#!/usr/bin/env bash
set -euo pipefail

network=rd-nexus-ci
bridge=br-rdnexus-ci
chain=RD_NEXUS_CI

if ! docker network inspect "$network" >/dev/null 2>&1; then
  docker network create --driver bridge --opt "com.docker.network.bridge.name=$bridge" "$network"
fi
test "$(docker network inspect --format '{{.Driver}} {{.EnableIPv6}} {{index .Options "com.docker.network.bridge.name"}}' "$network")" = "bridge false $bridge"

# PR 作业仅可访问公网 HTTP(S)，并与宿主机及内网服务隔离。
iptables -w -S DOCKER-USER >/dev/null
iptables -w -S "$chain" >/dev/null 2>&1 || iptables -w -N "$chain"
for private in 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16; do
  iptables -w -C "$chain" -d "$private" -j REJECT 2>/dev/null || iptables -w -I "$chain" 1 -d "$private" -j REJECT
done
iptables -w -C "$chain" -p tcp -m multiport --dports 80,443 -j RETURN 2>/dev/null \
  || iptables -w -A "$chain" -p tcp -m multiport --dports 80,443 -j RETURN
iptables -w -C "$chain" -j REJECT 2>/dev/null || iptables -w -A "$chain" -j REJECT
iptables -w -C DOCKER-USER -i "$bridge" -j "$chain" 2>/dev/null || iptables -w -I DOCKER-USER 1 -i "$bridge" -j "$chain"
iptables -w -C INPUT -i "$bridge" -j REJECT 2>/dev/null || iptables -w -I INPUT 1 -i "$bridge" -j REJECT
