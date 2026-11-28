# openwa

Helm chart for [OpenWA](https://github.com/rmyndharis/OpenWA) — WhatsApp API.

> **Single instance only.** A session lease stops two pods from launching the same session,
> but API keys and the audit log live in each pod's own `main.sqlite` (a key revoked or
> narrowed on one pod stays valid on the others), and WS rate-limit buckets and in-flight
> bulk batches are process-local. Keep `replicaCount: 1`. See
> [docs/13-horizontal-scaling.md](../../docs/13-horizontal-scaling.md).

## Install

```bash
helm install openwa oci://ghcr.io/netrumble/charts/openwa --version 0.32.1-netrumble.1 \
  --set secretEnv.API_MASTER_KEY=$(openssl rand -base64 32)
```

The app seeds the first admin key into an empty key table, on the first boot on a volume or after the table was
emptied, and stores it in `/app/data/.api-key` on the PVC: the `secretEnv.API_MASTER_KEY` you had set then, which
it never prints, or a generated key when that was left empty. Setting it later, on a release that already has
keys, seeds nothing, though a value under 32 characters or a known placeholder still stops the boot. The
post-install NOTES show how to read the key.

Every commit on `main` that passes CI is released as `<version>-netrumble.N`: a `fork-v*` git tag, the image
`ghcr.io/netrumble/openwa` and the chart `oci://ghcr.io/netrumble/charts/openwa`, which deploys that image. Name the
version, since Helm skips pre-release versions otherwise. A chart installed from a checkout needs `image.tag` set to a
released version.

## Configuration

`env` (→ ConfigMap) and `secretEnv` (→ Secret) are free-form maps: any variable
from the repo's `.env.example` works, e.g.:

```bash
helm install openwa ./charts/openwa \
  --set env.DATABASE_TYPE=postgres \
  --set env.DATABASE_HOST=postgres.default.svc \
  --set secretEnv.DATABASE_USERNAME=openwa \
  --set secretEnv.DATABASE_PASSWORD=...
```

Or bring your own Secret: `--set existingSecret=my-openwa-secret`.

The container port is fixed at 2785; do not set PORT in env (probes and the
Service targetPort are pinned to it) — service.port changes the Service port.

The kubelet startup probe allows `startupProbe.periodSeconds` x (`startupProbe.failureThreshold` - 1)
seconds for a boot, 295 by default. The first boot after an upgrade can build indexes on a large
`messages` table and convert its legacy message types before the port opens: raise
`startupProbe.failureThreshold`, or run the migrations first
([docs/14-migration-guide.md](../../docs/14-migration-guide.md), section 14.5).

Upgrade with `helm upgrade openwa ./charts/openwa --reset-then-reuse-values` (Helm 3.14 or later), or with
`-f values.yaml`. Plain `--reuse-values` renders the new templates with the old release's defaults, which
for a release installed from 0.24.0 keeps a 45 s `terminationGracePeriodSeconds` and a capability list
without `KILL`, so every pod stop ends in `SIGKILL`.

## Cross-namespace traffic

**Into OpenWA.** Pods in other namespaces reach the API through the Service, at
`http://<release>-openwa.<namespace>.svc.<clusterDomain>:<service.port>/api` (the NOTES printed after install show
the exact address), with an API key as from anywhere else.

**Out of OpenWA.** The SSRF guard refuses webhooks to private addresses, which is where cluster Services live. Set
`ssrf.allowClusterServices=true` to add `.svc.<clusterDomain>` to `SSRF_ALLOWED_HOSTS`: a webhook can then be
registered to any Service in any namespace, including namespaces created later, without touching the release.
Loopback, link-local (cloud metadata) and reserved addresses stay refused even under that suffix. Extra entries go in
`ssrf.allowedHosts` (exact names, or suffixes with a leading dot) and are merged with `env.SSRF_ALLOWED_HOSTS`.

With the switch on, the suffix opens every Service of the cluster, OpenWA's own included, to every outbound fetch the
gateway makes, not only to webhooks:

- any key allowed to register a webhook can POST to any Service, and a webhook that calls the send endpoint can loop,
  message after message;
- any key allowed to send media by URL can make OpenWA GET any Service (Prometheus, Grafana, an internal admin API)
  and receive the response body as a WhatsApp message, so the switch turns every such key into a reader of whatever
  in-cluster HTTP endpoint answers without authentication.

Narrow it with `networkPolicy.egress.namespaceSelector` to the namespaces that actually host receivers, and keep keys
that can send media by URL to the people you would trust with that access.

**NetworkPolicy.** `networkPolicy.enabled=true` renders a policy for the OpenWA pod: the API is open to
`networkPolicy.ingress.namespaceSelector` (every namespace when empty), webhooks may reach Pods in
`networkPolicy.egress.namespaceSelector`, the internet stays reachable without private ranges and metadata
(`networkPolicy.egress.allowInternet`), and DNS goes to `networkPolicy.dns.to`. The default DNS peer is stock
kube-dns / CoreDNS; replace it on clusters with a different resolver, or every lookup fails:

```yaml
networkPolicy:
  enabled: true
  dns:
    to:
      - ipBlock: { cidr: 169.254.20.10/32 } # NodeLocal DNSCache
      # OpenShift: - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: openshift-dns } }
```

The ingress rule only admits Pods of the selected namespaces. Traffic that does not come from a Pod is generally refused
once the policy is on: a `LoadBalancer` or `NodePort` Service (which may arrive from a node or client address) and an
ingress controller on `hostNetwork` can be cut off, and with a narrowed selector so can a Prometheus scraping through
`serviceMonitor`. Kubelet probes from the Pod's own node are not affected. Admit them in `networkPolicy.ingress.extra`, for example:

```yaml
networkPolicy:
  enabled: true
  ingress:
    extra:
      - from:
          - ipBlock: { cidr: 0.0.0.0/0 } # anything that reaches the node, e.g. a LoadBalancer
        ports:
          - port: http
            protocol: TCP
```

A database, Redis or S3 endpoint outside the selected namespaces needs a rule in `networkPolicy.egress.extra`.

All other values (`persistence`, `resources`, `ingress`, `serviceMonitor`, …) are
documented inline in [values.yaml](values.yaml). The chart does NOT bundle
PostgreSQL/Redis/MinIO — point `env` at your own, or stay on the SQLite default.
