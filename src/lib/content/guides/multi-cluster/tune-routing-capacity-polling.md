---
title: Tune routing capacity polling
description: Cap a workload cluster's TrafficMap weight at the replicas that its endpoint reports it can serve, with an alpha poll set in the chart or for one InferenceService.
status: preview
since: v1.3
---

A capacity poll lets a workload cluster cap its share of an [InferenceService](../../concepts/serving/inference-services.md)'s traffic at what it can serve. The control plane asks the cluster how many of the service's replicas can serve now, and counts no more than that in the cluster's [TrafficMap](../../concepts/rollouts-and-traffic/traffic-map.md) weight. Use it when a cluster knows better than the control plane what can serve: for example, how many of its [engine and decoder](../../concepts/serving/inference-services.md#components) pairs work together during a rollout. By default, in `Ceiling` mode, a report can lower a cluster's weight but never raise it, and a failed poll leaves the weight as it would be without one. [Reported mode](#reported-mode) makes the report the cluster's capacity instead: it replaces the replica count rather than capping it. A third mode, [`StaticWeights`](#staticweights-mode), runs no poll at all: it weighs each cluster by the replicas it's guaranteed, so a cluster's share doesn't move as it scales.

Multi-cluster routing is alpha, still in development, and off by default. Its API, the capacity settings included, can change without notice. You turn it on with the `ome-resources` chart's values `ome.multicluster.enabled`, `ome.multicluster.role` and `ome.multicluster.config.routing.enabled`, as [Step 1](#step-1-set-the-operator-defaults) shows.

<div class="prerequisites" markdown>

- A control-plane cluster running OME v1.3 or later, installed with the `ome-resources` chart as the release `ome` in the namespace `ome`, with multi-cluster on in the control-plane role. You need Helm and `kubectl` access to it.
- Workload clusters registered on the control plane as [WorkloadClusters](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster). The examples call them `worker-a` and `worker-b`.
- The InferenceService `qwen3-0-6b` in the namespace `qwen3-0-6b` on the control plane, placed on both workload clusters with the `placement` block in Step 2's manifest, and the `deploymentMode: OMENative` that [placement needs](../../concepts/rollouts-and-traffic/traffic-map.md#placement-needs-omenative). Check it with `kubectl get inferenceservice qwen3-0-6b -n qwen3-0-6b -o jsonpath='{.status.placement.phase}'`, which prints `Placed`.
- A capacity reporter for the InferenceService on each workload cluster, reachable from the controller's pods at the URL in [The report format](#the-report-format). OME doesn't provide one.

</div>

## How the poll caps a cluster's weight

This section describes the default mode, `Ceiling`. [Reported mode](#reported-mode) changes what the readings mean and what a failed poll does.

A workload cluster that has admitted the InferenceService and reports an endpoint for it is a home, with an entry in the TrafficMap. OME polls a home every `period`, keeps its last `samples` readings, and takes the `quorum`-th lowest as its ceiling. With `quorum: 2`, the readings 4, 1 and 4 give a ceiling of 4, since one low reading can't set it alone, and 1, 4 and 1 give 1.

The entry's `capacity.allocated` becomes the lower of the admitted replicas and the ceiling, and [the weight follows from it](../../concepts/rollouts-and-traffic/traffic-map.md#how-ome-sets-the-weights). A ceiling of 0 takes all of the home's traffic away, even with a probe's `allFailedPolicy: PreserveTraffic`.

After a failed poll, the home has no ceiling, and goes back to its admitted replicas until `quorum` polls in a row succeed. So a network fault can leave a home with more traffic than it can serve for a while, but can't take its traffic away. A home also starts over with no readings when the controller restarts or changes leader, when you change a capacity setting, or when its endpoint changes.

## The report format

A poll is one request, with the poll's `method` and no body, to the entry's `endpoint` followed by the poll's `path`. The endpoint is the `status.url` of the service's copy on that workload cluster, so the poll URL depends on the cluster's ingress. For `worker-a`:

| Workload cluster's ingress | Poll URL |
| --- | --- |
| Gateway API with [per-service subdomains](../networking/gateway-host-schemes.md#per-service-subdomains) | `http://qwen3-0-6b.qwen3-0-6b.worker-a.example.com/capacity` |
| Gateway API with the default [shared host](../networking/gateway-host-schemes.md#shared-host-with-a-path-prefix) | `http://llm.worker-a.example.com/qwen3-0-6b/qwen3-0-6b/capacity` |
| Kubernetes Ingress | `http://qwen3-0-6b.qwen3-0-6b.worker-a.example.com:8080/capacity`, on the engine Service's port, not your Ingress controller's |

OME's HTTPRoute or Ingress sends all paths under the endpoint to the serving port, which answers the poll with a 404. Route the poll to your reporter in one of two ways:

- When the reporter is the service's [router](../../concepts/serving/inference-services.md#components), answering the path on another of its ports, set `spec.router.capacityEndpoint`: [OME then routes the path for you](#route-the-poll-to-a-router-port).
- Otherwise, add a route of your own that sends the poll URL to your reporter. For an HTTPRoute on the same Gateway, the Gateway API gives your longer path precedence over OME's. For a separate Ingress, precedence depends on your Ingress controller.

Your reporter answers with status 200 and a JSON body in the `Report` format, the only one that OME reads:

```json
{"servable": 4, "observedAt": "2026-09-28T10:00:00Z"}
```

This is the body in the default mode, `Ceiling`. In [Reported mode](#reported-mode), OME reads a required `weight` field in place of `servable`. Each mode ignores the other's field whatever its value holds, so one reporter can answer with both at once.

| Field | What it holds |
| --- | --- |
| `servable` | Required. How many replicas the home can serve now, as a whole number, 0 or more. For separate engine and decoder components, count the pairs that work together. |
| `observedAt` | Required. When the reporter worked out the count, in RFC 3339 with a time zone. A report fails once it's `maxAge` old, or when it's from the future. |

- Count replicas, not utilization or request slots: OME compares the count with the admitted replicas.
- Answer at the path itself, with no login: the poll sends no credentials, and OME doesn't follow redirects.
- Keep the reporter's clock in step with the control plane's.

### Route the poll to a router port

When the reporter is the service's router, answering the poll's path on a port other than the serving port, such as its metrics port, you don't need a route of your own. Name the path and the port in [`spec.router.capacityEndpoint`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-RouterCapacityEndpoint):

```yaml
spec:
  router:
    capacityEndpoint:
      path: /capacity
      port: 9090
```

| Field | What it sets |
| --- | --- |
| `path` | The path that the rule matches, exactly: the poll's `path`. The API server rejects `/`, which would send every request to `port`, and a path that differs from an enabled `spec.routing.capacity.path` in the same spec, with `spec.router.capacityEndpoint.path "/router/capacity" must equal spec.routing.capacity.path "/capacity", which the control plane polls`. Nothing compares it with the chart's poll, so match that `path` yourself. |
| `port` | The router Service port that answers `path`, 1 through 65535. |

Each serving cluster's top-level HTTPRoute gets a second rule that sends exactly `path` to the router Service on `port`; every other path still reaches the serving port, since the exact match outranks the route's prefix rule like a longer path of your own. On the default shared host, the rule matches the path under the service's prefix — `/qwen3-0-6b/qwen3-0-6b/capacity`, the poll URL's path in the table above — and rewrites it, so the router answers `/capacity` on either host scheme. [Ingress and external access](../../concepts/rollouts-and-traffic/ingress.md#routes) describes the rule.

- OME adds the rule only while the router Service exposes `port`. With a wrong port, the poll keeps reaching the serving port and its 404 while the controller logs `Router Service does not expose the capacity endpoint port; capacity path not routed`; nothing shows in the service's status.
- The field shapes HTTPRoutes only. On a workload cluster with a Kubernetes Ingress, keep a route of your own.
- Set the field on the InferenceService: the API server rejects `capacityEndpoint` in a serving runtime's `routerConfig`, with `routerConfig: capacityEndpoint is not supported on serving runtimes; set spec.router.capacityEndpoint on the InferenceService`.

## Reported mode

`mode: Reported` makes an accepted report the cluster's capacity, in place of its replica count. A report of 4 counts like four ready replicas on a factor-1 cluster, so it can raise the cluster's weight as well as lower it. OME applies the report as it is: the admitted replicas don't cap it, and the cluster's [capacity factor](weight-traffic-for-heterogeneous-clusters.md) doesn't scale it — fold the hardware into the number instead. A cluster without a usable report keeps its replica-based weight, so a broken reporter costs the cluster its report, not its traffic. A report of 0 takes all of the cluster's traffic away, even with a probe's `allFailedPolicy: PreserveTraffic`; a probe gate or a drain still holds a cluster at 0, whatever it reports.

One thing a positive report can't do is make a cluster without ready replicas routable: it applies only while the entry's `capacity.ready` is above 0 — the ready replicas that placement observes on the cluster. An answered poll isn't proof that the cluster can serve, since a gateway can forward the poll to a reporter, such as a router, that answers while nothing serves. Until a replica turns ready, OME holds the report: the cluster keeps its replica-based weight — 0, without ready replicas — and its entry carries no `reportedWeight` and keeps `capacity.source: ControlPlane`, with `capacity.fallbackReason` naming the hold, as [A home falls back to its admitted replicas](#a-home-falls-back-to-its-admitted-replicas) describes. One ready replica applies the full report at once; the count doesn't cap it. A report of 0 applies with or without ready replicas, since it adds no weight the cluster can't serve.

Add `mode: Reported` to the `capacity` block, in the chart's values or in `spec.routing.capacity`. A `spec.routing.capacity` block replaces the chart's poll as a whole, so set the mode there too, or the service polls in `Ceiling` mode:

```yaml
spec:
  routing:
    capacity:
      mode: Reported
      path: /capacity
      method: GET
      format: Report
      samples: 4
      quorum: 3
      period: 10s
      timeout: 3s
      maxAge: 60s
```

The poll runs as in the other sections, but reads its results differently:

- The report's count field is `weight`, required in place of `servable`: what the cluster can serve, in replicas, 0 or more. Fractions are fine, as in `{"weight": 2.5, "observedAt": "2026-09-28T10:00:00Z"}`, since only the ratios between clusters matter. A body without `weight` fails the poll with `capacity report has no weight`, and the value must be a number, finite and at most 2147483647.
- `quorum` is how many readings the window must hold before a report applies, and the value applied is the window's lower median, not the `quorum`-th lowest. A reading too high would overload the cluster as surely as one too low starves it, so a single outlier in either direction can't move the weight; of two readings, the smaller wins.
- A failed poll doesn't clear the window. Readings younger than `maxAge` keep setting the weight, so each `period` that `maxAge` spans beyond `quorum` times `period` carries the cluster through one more failed poll — the example above rides out about three. Once fewer than `quorum` fresh readings remain, the cluster goes back to its replica-based weight.

While failed polls run down the cached readings, the TrafficMap shows the fallback coming before the weight changes: the entry's `capacity.fallbackReason` names the failure, and `CapacityFallback` turns `True`.

On the TrafficMap, `spec.capacityMode` is `Reported`, and an entry whose report applies carries it in `capacity.reportedWeight`, with `capacity.source: Endpoint`. A fractional weight shows in canonical form: `2.5` shows as `2500m`. The entry's `allocated` and `ready` stay for diagnosis, and `factor` is left out. List the entries:

```bash
kubectl get trafficmap qwen3-0-6b -n qwen3-0-6b \
  -o jsonpath='{range .spec.entries[*]}{.cluster}{" "}{.weight}{" "}{.capacity.reportedWeight}{" "}{.capacity.source}{" "}{.capacity.allocated}{" "}{.capacity.ready}{"\n"}{end}'
```

When `worker-a` reports a weight of 3 and `worker-b` reports 1, each with two admitted, ready replicas:

```output
worker-a 3 3 Endpoint 2 2
worker-b 1 1 Endpoint 2 2
```

`worker-a` gets three quarters of the traffic: its report counts, not its two replicas, which a `Ceiling` poll would never let it exceed. [Traffic map](../../concepts/rollouts-and-traffic/traffic-map.md#how-ome-sets-the-weights) describes how the weights follow.

In the chart, `mode: Reported` without the rest of the poll stops the controller from starting: see [The controller rollout doesn't finish](#the-controller-rollout-doesnt-finish). In `spec.routing.capacity`, the API server rejects it, with the message from [Step 2](#step-2-set-a-poll-for-one-service). Like any other capacity change, switching modes starts the homes over with no readings.

## StaticWeights mode

`mode: StaticWeights` weighs each cluster by the replicas it's guaranteed, not the replicas it runs, and polls no endpoint: no reporter, no route, and none of the poll fields. Use it to pin each cluster's share of the traffic. In the other modes the weight follows the live counts, so a cluster that autoscales its engine up under load pulls traffic from the other clusters; in `StaticWeights` the weight holds still while the cluster scales inside its band.

A cluster's guaranteed count is the sum, over the engine and the decoder, of the `maxReplicas` that the cluster's copy gets:

- In modes `Split` and [`SplitByCapacity`](overview.md#placement), which divide the replicas across the clusters, each component counts the top of the cluster's [replica band](../../concepts/rollouts-and-traffic/traffic-map.md#how-a-split-placement-divides-the-replicas): its `max`-side share, its [`maxPerCluster` cap](../../concepts/rollouts-and-traffic/traffic-map.md#a-cap-on-each-clusters-share), or its fixed share when the copy can't grow.
- In `Single` and `All`, each cluster runs the whole spec, so each component counts the service's own `maxReplicas`, or its `minReplicas` when it declares no `maxReplicas`.
- The router never counts. The engine and decoder counts are summed, not paired, so when every replica uses the same accelerators, the sum weighs the cluster in proportion to the accelerators it's guaranteed.
- The count is 0 when the engine or the decoder is guaranteed nothing on the cluster, which can't serve without it. In `Single` and `All`, a component that declares neither `maxReplicas` nor `minReplicas` is guaranteed nothing.

The cluster's weight is its guaranteed count times its [capacity factor](weight-traffic-for-heterogeneous-clusters.md), while a replica is ready there. The live counts gate the weight, but never scale it: a cluster with no ready replica — or [one the control plane can't read](../../concepts/rollouts-and-traffic/traffic-map.md#a-cluster-the-control-plane-cant-read) — weighs 0, and one ready replica earns the whole guaranteed count. A probe gate, a drain or a placement move holds a cluster at 0 as in any other mode. Nothing else moves the weights.

Set the mode alone, without the poll fields. In the chart's values:

```yaml
ome:
  multicluster:
    config:
      routing:
        capacity:
          mode: StaticWeights
```

A `path` beside the mode there stops the controller from starting: see [The controller rollout doesn't finish](#the-controller-rollout-doesnt-finish). For one InferenceService, set the mode in `spec.routing.capacity`, where the API server rejects it next to any poll field, with `StaticWeights polls no endpoint and must not be combined with capacity poll fields`. The block replaces the chart's poll as a whole, so the service polls nothing whatever the chart sets:

```yaml
spec:
  routing:
    capacity:
      mode: StaticWeights
```

To opt one service out of a chart-wide `StaticWeights`, give it a poll of its own, or `disabled: true` for plain replica counts, as [Turn the poll off](#turn-the-poll-off) shows.

On the TrafficMap, `spec.capacityMode` is `StaticWeights`, and each entry carries its count in `capacity.guaranteedReplicas`. The entry keeps `allocated` and `ready` for diagnosis, `factor` shows as usual, and `source` stays `ControlPlane`: the count comes from the spec and the placement plan, not from an endpoint. For the InferenceService `qwen3-0-6b`, placed in mode `All` on `worker-a` and `worker-b` with an engine of `minReplicas: 2` and `maxReplicas: 4`, each cluster is guaranteed the whole `maxReplicas`, 4. List the entries:

```bash
kubectl get trafficmap qwen3-0-6b -n qwen3-0-6b \
  -o jsonpath='{range .spec.entries[*]}{.cluster}{" "}{.weight}{" "}{.capacity.guaranteedReplicas}{" "}{.capacity.allocated}{" "}{.capacity.ready}{"\n"}{end}'
```

When `worker-a` has autoscaled to four replicas while `worker-b` runs two:

```output
worker-a 1 4 4 4
worker-b 1 4 2 2
```

The clusters split the traffic evenly — 4:4, reduced to 1 and 1 — and `worker-a`'s two extra replicas pull no traffic from `worker-b`, where the live counts alone would weigh them 2 to 1.

Since nothing polls, the [`CapacityFallback` condition](../../concepts/rollouts-and-traffic/traffic-map.md#capacityfallback) stays `False` with the reason `CapacityPollingDisabled`, and the `ome_trafficmap_capacity_fallback_homes` gauge isn't recorded. One failure shows on the entries instead: when OME can't work out a cluster's guaranteed count — for example, the service declares no `engine`, `decoder` or `router` block to read a size from — the entry keeps its replica-based weight, carries no `guaranteedReplicas`, and its `capacity.fallbackReason` reads `guaranteed capacity is unavailable:`, then the error.

## Step 1: Set the operator defaults

Set the poll for all routed InferenceServices under `ome.multicluster.config.routing.capacity`, in your `ome-resources` values file. Do this once they all have reporters: a service without one falls back on all its homes, and keeps its `CapacityFallback` condition `True`. To poll only some services, leave the block out, and give each a poll as in [Step 2](#step-2-set-a-poll-for-one-service).

This example turns routing on, with the poll from the chart's comments:

```yaml title="values.yaml"
ome:
  multicluster:
    enabled: true
    role: control-plane
    config:
      placement:
        memberOperatorNamespace: ome
      routing:
        enabled: true
        capacity:
          path: /capacity
          method: GET
          format: Report
          samples: 10
          quorum: 2
          period: 10s
          timeout: 3s
          maxAge: 30s
```

Every control plane also sets [`placement.memberOperatorNamespace`](../operate-ome/configure-the-controller.md#opt-in-to-capacity-based-placement), the namespace that OME runs in on the workload clusters: the chart refuses to render the control-plane role without it. Keep your other values, such as a [routing health probe](routing-health-probes.md), in the same file: `helm upgrade` resets the values that aren't in it to the chart's defaults.

| Field | What it sets |
| --- | --- |
| `mode` | `Ceiling`, the default: a report caps the cluster's weight. `Reported`: a report is the cluster's capacity. See [Reported mode](#reported-mode). `StaticWeights`: no poll — the cluster weighs its guaranteed replicas, and the mode is set alone, without the poll fields. See [StaticWeights mode](#staticweights-mode). |
| `path` | The path added to a home's endpoint, starting with `/`. Setting it turns the poll on. |
| `method` | `GET` or `POST`. |
| `format` | `Report`. |
| `options` | Leave it out: `Report` takes none. |
| `samples` | How many readings to keep for each home. At least 1, and at most the chart's [`routing.observer.maxSamples`](#the-observer-limits), 100 by default. |
| `quorum` | Which reading, from the lowest, sets the ceiling. In [Reported mode](#reported-mode), how many readings the window must hold. At least 1, and at most `samples`. |
| `period` | How often to poll, as a duration such as `10s`. At least the chart's [`routing.observer.minPeriod`](#the-observer-limits), `1s` by default. |
| `timeout` | How long a poll can take. Shorter than `period`. |
| `maxAge` | How long a reading counts, from its `observedAt`. At least `quorum` times `period`. |

Once you set `path`, every field but `mode` and `options` is required, or the controller doesn't start: see [The controller rollout doesn't finish](#the-controller-rollout-doesnt-finish).

To choose the values:

- Raise `quorum` when successive polls can reach different reporters behind a load balancer. A drop then applies only when `quorum` readings agree, after at least `quorum` polls.
- Give `maxAge` room above `quorum` times `period` for the time that the reporter holds a figure before it answers. A reporter that freezes loses its home's ceiling within `maxAge`.

Upgrade the release with the chart version that you already run, 1.3.0 or later:

```bash
helm upgrade --install ome oci://ghcr.io/moirai-internal/charts/ome-resources \
  --namespace ome --version 1.3.0 -f values.yaml
```

Helm reports that the release `ome` has been upgraded, and the controller restarts with the new settings. Check that it's back up:

```bash
kubectl rollout status deployment ome-controller-manager -n ome
```

When the rollout finishes, kubectl prints:

```output
deployment "ome-controller-manager" successfully rolled out
```

## Step 2: Set a poll for one service

Give one InferenceService its own poll in its `spec.routing.capacity`, with or without a poll in the chart. It replaces the chart's poll as a whole, so set every field but `mode` and `options` — unless the block sets [`mode: StaticWeights`](#staticweights-mode), which takes the mode alone. For endpoints that spread polls across several reporters, this poll keeps four readings, needs three to agree before it lowers a ceiling, and lets a reading count for four periods:

```yaml title="isvc.yaml"
apiVersion: ome.io/v1beta1
kind: InferenceService
metadata:
  name: qwen3-0-6b
  namespace: qwen3-0-6b
spec:
  deploymentMode: OMENative
  model:
    name: qwen3-0-6b
  runtime:
    name: srt-qwen3-0-6b
  engine:
    minReplicas: 2
    maxReplicas: 2
  placement:
    policy: ClusterAffinity
    mode: All
    clusterAffinity:
      - matchFields:
          - key: metadata.name
            operator: In
            values: [worker-a, worker-b]
  routing:
    capacity:
      path: /capacity
      method: GET
      format: Report
      samples: 4
      quorum: 3
      period: 10s
      timeout: 3s
      maxAge: 40s
```

The API server rejects a poll that's missing a field, with the message `an enabled capacity poll must specify path, method, format, period, timeout, samples, quorum, and maxAge`. It accepts some other mistakes: see [The TrafficMap doesn't pick up the poll](#the-trafficmap-doesnt-pick-up-the-poll).

```bash
kubectl apply -f isvc.yaml
```

```output
inferenceservice.ome.io/qwen3-0-6b configured
```

The new settings start the homes over with no readings, so they get their ceilings from the third poll on, about 20 seconds later.

## Step 3: Watch the capacity state

Check the TrafficMap, which has the InferenceService's name and namespace. Its `CapacityFallback` condition sums up the homes:

```bash
kubectl get trafficmap qwen3-0-6b -n qwen3-0-6b \
  -o 'custom-columns=FALLBACK:.status.conditions[?(@.type=="CapacityFallback")].status,REASON:.status.conditions[?(@.type=="CapacityFallback")].reason,MESSAGE:.status.conditions[?(@.type=="CapacityFallback")].message'
```

```output
FALLBACK   REASON                      MESSAGE
False      EndpointCapacityAvailable   endpoint capacity is available for all 2 home(s)
```

While any home has no current report, it's `True` with the reason `EndpointCapacityUnavailable`: see [A home falls back to its admitted replicas](#a-home-falls-back-to-its-admitted-replicas). [Traffic map](../../concepts/rollouts-and-traffic/traffic-map.md#capacityfallback) lists its other reasons.

List each home's weight and capacity:

```bash
kubectl get trafficmap qwen3-0-6b -n qwen3-0-6b \
  -o jsonpath='{range .spec.entries[*]}{.cluster}{" "}{.weight}{" "}{.capacity.allocated}{" "}{.capacity.ready}{" "}{.capacity.source}{" "}{.capacity.reported}{"\n"}{end}'
```

When `worker-a` reports 3 and `worker-b` reports 1, and both have two ready replicas:

```output
worker-a 2 2 2 ControlPlane 3
worker-b 1 1 2 Endpoint 1
```

On `worker-b`, the ceiling of 1 lowers `allocated` from 2 to 1, so `source` is `Endpoint`. On `worker-a`, the ceiling of 3 is above the two admitted replicas, so `source` stays `ControlPlane`. Its `reported` value is 3, which a failed poll would leave empty. The weights 2 and 1 give `worker-a` two thirds of the traffic.

OME leaves out `allocated` and `ready` when they're 0, so a missing number means 0. [Traffic map](../../concepts/rollouts-and-traffic/traffic-map.md#read-a-trafficmap) describes the fields.

While the poll is on, the gauge `ome_trafficmap_capacity_fallback_homes`, with the labels `namespace` and `trafficmap`, counts the homes without a current report. Alert when it stays above 0.

[`kubectl ome placement endpoint`](../../reference/kubectl-ome/placement.md#endpoint) shows the condition and a code for each home's fallback reason and, with `-o wide`, its capacity source. The command reads alpha features.

## Turn the poll off

To turn the poll off for one InferenceService, whatever the chart sets, replace the `capacity` block in `isvc.yaml` with `disabled: true`:

```yaml
spec:
  routing:
    capacity:
      disabled: true
```

Apply the file again:

```bash
kubectl apply -f isvc.yaml
```

```output
inferenceservice.ome.io/qwen3-0-6b configured
```

OME stops polling the service's homes, and `CapacityFallback` turns `False` with the reason `CapacityPollingDisabled`. Don't use `spec.routing.enabled: false` for this: it takes the service out of routing, and OME deletes its TrafficMap.

To stop the chart's poll, remove the `capacity` block from your values file, and run `helm upgrade` again. OME keeps polling for InferenceServices that set their own `spec.routing.capacity`.

## The observer limits

One chart block, `ome.multicluster.config.routing.observer`, bounds the work that the capacity polls and the [routing health probes](routing-health-probes.md) create, across all routed InferenceServices. These are the chart's defaults:

```yaml
ome:
  multicluster:
    config:
      routing:
        observer:
          maxConcurrentReconciles: 8
          maxConcurrentRequests: 16
          maxResponseBytes: 65536
          minPeriod: 1s
          maxSamples: 100
```

| Field | What it bounds |
| --- | --- |
| `maxConcurrentReconciles` | How many TrafficMaps OME updates at once. |
| `maxConcurrentRequests` | How many poll and probe requests OME has underway at once. The two kinds share the budget. |
| `maxResponseBytes` | How many bytes OME reads from an answer. A longer report fails its poll with `reading capacity response: response exceeds configured limit of 65536 bytes`. A probe stops reading there, and passes or fails on the status alone. |
| `minPeriod` | The shortest `period` a poll or a probe can set. |
| `maxSamples` | The most readings a poll's `samples` can keep. |

With `routing.enabled: true`, all five limits are required, even when the chart sets no poll or probe. A limit that you leave out of your values file keeps its default, but one set to 0, or removed with `null`, stops the controller from starting, like a bad poll: see [The controller rollout doesn't finish](#the-controller-rollout-doesnt-finish). OME checks the chart's poll and probe against `minPeriod` and `maxSamples` when the controller starts, and a `spec.routing` block when it picks the block up, where a broken bound [freezes the TrafficMap](#the-trafficmap-doesnt-pick-up-the-poll) like any other mistake in the block.

A poll or probe waits for one of the `maxConcurrentRequests` slots before it's sent. The wait can't fail it, since its `timeout` starts with the request. But when many homes share the budget, the time between a home's attempts grows past `period`, which shows as a probe's [`lastProbeTime`](routing-health-probes.md#step-3-check-the-probe-state) falling behind. Raise `maxConcurrentRequests` in your values file when that happens.

## Troubleshooting

### The controller rollout doesn't finish

With an unusable multi-cluster setting, the new controller pods exit when they start, and `kubectl rollout status` fails with `deployment "ome-controller-manager" exceeded its progress deadline`. Find the setting in the controller's log:

```bash
kubectl logs -n ome -l control-plane=ome-controller-manager --tail=-1 | grep 'invalid multi-cluster configuration'
```

The error names the setting. For example:

- A period without a unit gives `routing.capacity.period: "10" is not a duration (use forms like "30s", "5m")`.
- A timeout as long as the period gives `routing.capacity.timeout (10s) must be shorter than routing.capacity.period (10s)`.
- A period under [the observer's floor](#the-observer-limits) gives `routing.capacity.period (500ms) must be at least routing.observer.minPeriod (1s)`.
- An observer limit set to 0 or `null` gives `routing.observer.maxSamples must be positive when routing is enabled`.
- [`mode: Reported`](#reported-mode) without the poll's other fields gives `routing.capacity.mode Reported requires capacity polling`.
- [`mode: StaticWeights`](#staticweights-mode) beside a `path` gives `routing.capacity.mode StaticWeights polls no endpoint; routing.capacity.path must be empty`.

Fix the value in your values file, and run `helm upgrade` again.

### The TrafficMap doesn't pick up the poll

`kubectl apply` accepts some mistakes in `spec.routing.capacity` that OME refuses later. Until you fix them, OME stops polling and probing the service's homes, and [its TrafficMap stops updating](../../concepts/rollouts-and-traffic/traffic-map.md#where-it-comes-from): it keeps its last weights and conditions — a published map keeps `Published` `True` — and its `spec.observedISVCGeneration` stays behind the InferenceService's `metadata.generation`, which is what shows the stop. A new InferenceService gets no TrafficMap. A [probe](routing-health-probes.md) error has the same effect. Find the error in the controller's log:

```bash
kubectl logs -n ome -l control-plane=ome-controller-manager --tail=-1 | grep -E 'validate routing policy|resolve (capacity|probe) policy'
```

For example:

| Problem | Error |
| --- | --- |
| `maxAge` is shorter than `quorum` times `period` | `validate routing policy: spec.routing.capacity.maxAge (20s) must span at least quorum (3) period intervals` |
| A format other than `Report`, such as `report` | `resolve capacity policy: spec.routing.capacity.format "report" is not registered in this build (available: [Report])` |
| `period` is under the chart's [`routing.observer.minPeriod`](#the-observer-limits) | `resolve capacity policy: spec.routing.capacity.period (500ms) must be at least routing.observer.minPeriod (1s)` |
| `samples` is over the chart's [`routing.observer.maxSamples`](#the-observer-limits) | `resolve capacity policy: spec.routing.capacity.samples (200) must not exceed routing.observer.maxSamples (100)` |

Fix the field, and apply `isvc.yaml` again.

### A home falls back to its admitted replicas

When the `CapacityFallback` condition is `True`, its message counts the homes without a current report, as in `1 of 2 home(s) lack a current capacity observation; inspect spec.capacityMode and spec.entries[].capacity.fallbackReason`. List each home's reason:

```bash
kubectl get trafficmap qwen3-0-6b -n qwen3-0-6b \
  -o jsonpath='{range .spec.entries[*]}{.cluster}{": "}{.capacity.fallbackReason}{"\n"}{end}'
```

When `worker-b`'s poll reaches the model server instead of your reporter, and `worker-a` has its ceiling:

```output
worker-a:
worker-b: capacity endpoint returned HTTP 404
```

In [Reported mode](#reported-mode), a reason can appear while the home still has its weight from earlier reports, in `capacity.reportedWeight`: the home falls back to its replica-based weight only once fewer than `quorum` of them are younger than `maxAge`.

The reason says what to fix:

| `fallbackReason` | What it means |
| --- | --- |
| `no capacity report yet`, or `capacity report awaiting quorum (1/3 accepted samples)` | Nothing's wrong. The home gets its value once it has `quorum` accepted readings: in `Ceiling` mode from polls in a row, in [Reported mode](#reported-mode) from any polls within `maxAge`. |
| `reported capacity is not applied: placement observes no ready replicas on this cluster` | Only in [Reported mode](#reported-mode). The poll works and the home's positive report is current, but no ready replica shows in its `capacity.ready`, so the report waits and the home keeps its replica-based weight of 0. A ready replica applies it at once. A current report isn't a fallback: this reason alone doesn't turn `CapacityFallback` `True` or count in the gauge. When a poll also fails, the entry keeps the poll's reason instead, which does both. |
| `capacity report is stale (at least configured maximum age 40s)`, or `capacity report awaiting quorum after stale samples expired (2/3 accepted samples)` | The reporter updates less often than `maxAge`, has frozen, or has a clock that runs behind. Fix it, or raise `maxAge`. |
| `capacity report timestamp is in the future` | The reporter's clock runs ahead of the controller's. |
| `capacity endpoint unreachable:`, then the error | A DNS, connection or TLS error, or no answer within `timeout`. Check the network path from the controller's pods, or raise `timeout`. |
| `capacity endpoint returned HTTP`, then the status | 404: the path doesn't reach your reporter — the route is missing, as [The report format](#the-report-format) explains, or [`spec.router.capacityEndpoint`](#route-the-poll-to-a-router-port) names a port that the home's router Service doesn't expose. 3xx: OME doesn't follow redirects. 401 or 403: the poll sends no credentials. |
| `capacity response is not a valid report:`, then the error, `capacity report has no servable count`, `capacity report has no weight`, `capacity report has no observedAt stamp`, `capacity report is negative (-1)`, or `capacity report must be finite and no greater than int32 maximum` | The body isn't the report that the poll's mode reads, as [The report format](#the-report-format) and [Reported mode](#reported-mode) describe, or is empty, as with `method: HEAD`. A negative count isn't read as 0. |
| `capacity report unavailable` | A poll failed without a more specific error. |
| `reading capacity response:` or `capacity request did not complete:`, then the error | The body is longer than the chart's [`routing.observer.maxResponseBytes`](#the-observer-limits), or the poll ran out of time. |
| `capacity target is invalid:`, `capacity request URL is invalid:` or `capacity request could not be built:`, then the error | OME can't build a request from the entry's `endpoint` and the `path`. |
| `capacity observation could not be submitted:`, then the error | The controller was starting or stopping, as in a restart. It clears on its own. |

## Next steps

- [Traffic map](../../concepts/rollouts-and-traffic/traffic-map.md): how OME builds the TrafficMap and works out each home's weight.
- [Configure routing health probes](routing-health-probes.md): set a cluster's weight to zero when its endpoint stops answering.
- [Weight traffic for heterogeneous clusters](weight-traffic-for-heterogeneous-clusters.md): count one cluster's replicas for more than another's.
- [Drain a workload cluster](drain-a-workload-cluster.md): hold a workload cluster at zero weight with `kubectl ome traffic drain`, whatever its capacity.
- [Publish a global endpoint](publish-a-global-endpoint.md): serve the InferenceService on one hostname that splits its traffic by the TrafficMap's weights.
