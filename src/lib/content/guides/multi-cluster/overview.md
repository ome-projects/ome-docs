---
title: Multi-cluster overview
description: Learn how alpha multi-cluster serving places one InferenceService on several workload clusters and splits its traffic across them, and find every multi-cluster page in the order you need it.
status: preview
since: v1.3
---

Multi-cluster serving runs one [InferenceService](../../concepts/serving/inference-services.md) on several Kubernetes clusters. You create the InferenceService on one cluster, the control plane. OME copies it onto the workload clusters that its placement chooses, where each cluster's own OME serves it, and can split its traffic across them behind one hostname. This page explains the parts, then links every multi-cluster page in the order you need it.

Multi-cluster serving is alpha, still in development, and off by default. Its APIs, settings and `kubectl ome` commands can change between releases. One of its parts isn't usable yet: registering a workload cluster through a ClusterProfile. To turn it on, give one cluster the control-plane role and register the workload clusters there, as [Set up multi-cluster serving](set-up-multi-cluster.md) shows.

## How the parts fit together

| Part | Lives on | What it does |
| --- | --- | --- |
| [Control-plane role](#the-control-plane) | One cluster | Holds the InferenceServices that you place, and places them. Runs no serving pods. |
| [WorkloadCluster](#workload-clusters) | The control-plane cluster, one for each workload cluster | Registers a workload cluster through a kubeconfig Secret. Its `Ready` condition says whether OME can reach the cluster. |
| [`spec.placement`](#placement) | An InferenceService on the control-plane cluster | Chooses the workload clusters, and how the service's replicas spread across them. |
| Derived InferenceService | Each workload cluster that placement chooses | The copy that OME writes there, and that the cluster's own OME serves. |
| [TrafficMap](#routing-and-the-global-endpoint) | The control-plane cluster, next to each placed InferenceService, while routing is on | Each workload cluster's share of the service's requests. |
| [Global endpoint](#routing-and-the-global-endpoint) | A Gateway API HTTPRoute on the control-plane cluster | One hostname for the service, which splits its requests by the TrafficMap's weights. |

## The control plane

One cluster runs OME's controller with the `ome-resources` values `ome.multicluster.enabled: true` and `ome.multicluster.role: control-plane`. It keeps the InferenceServices that set `spec.placement`, and runs the WorkloadCluster controller and placement, and, when you turn them on, routing and the endpoint publisher.

It serves nothing itself: the role turns off the controllers that run InferenceServices, models and runtimes on that cluster, and one webhook, as [What the control-plane role turns off](../../reference/operate-ome/controller-manager-flags.md#what-the-control-plane-role-turns-off) lists. Models and runtimes live on the workload clusters.

## Workload clusters

Each workload cluster runs an ordinary OME installation, which serves the copies that placement writes there. You register each one on the control plane as a [WorkloadCluster](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster), a cluster-scoped object whose `spec.clusterSource.kubeConfig` names a Secret with a kubeconfig for the cluster. The API also has `clusterProfileRef`, a reference to a SIG-Multicluster ClusterProfile, which OME doesn't support yet.

The WorkloadCluster controller checks each registered cluster with one `/version` request through its kubeconfig, every minute by default, and writes the result into the WorkloadCluster's `Ready` condition. Placement considers only the WorkloadClusters whose `Ready` is `True`. [`kubectl ome cluster status`](../../reference/kubectl-ome/cluster.md) shows the condition.

On each workload cluster, the `ome-resources` value `ome.multiclusterAccess.enabled: true` installs the ClusterRole `ome-multicluster-access`, which holds the permissions that the identity in the kubeconfig needs there.

## Placement

An InferenceService on the control-plane cluster opts in with [`spec.placement`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-PlacementSpec). Its `policy` is `ClusterAffinity`, the only one, and its `mode` says how many workload clusters serve it, and how its replicas spread across them:

| Mode | Places the InferenceService |
| --- | --- |
| `Single` | On one workload cluster, the winner of a race among the candidates. OME removes the copies on the others. |
| `All` | On every candidate that admits it. Each copy autoscales on its own cluster, against that cluster's quota. |
| `Split` | Across the candidates, with its replicas divided in exact weighted shares. See [How a Split placement divides the replicas](../../concepts/rollouts-and-traffic/traffic-map.md#how-a-split-placement-divides-the-replicas). |
| `SplitByCapacity` | Across the candidates, with its replicas divided by the accelerator capacity that each one reports. It waits until the control plane [opts in](../operate-ome/configure-the-controller.md#opt-in-to-capacity-based-placement). |

The terms in `clusterAffinity` select the WorkloadClusters that can be candidates: `matchExpressions` match their labels, and `matchFields` their names. Without `clusterAffinity`, every WorkloadCluster matches. The mode is [fixed at create](../../concepts/rollouts-and-traffic/traffic-map.md#placement-is-fixed-at-create): to place a service another way, delete it and create it again.

This InferenceService, `chat` in the namespace `prod`, asks to be served from both workload clusters, `cluster-a` and `cluster-b`:

```yaml title="chat.yaml"
apiVersion: ome.io/v1beta1
kind: InferenceService
metadata:
  name: chat
  namespace: prod
spec:
  deploymentMode: OMENative
  model:
    name: qwen3-8b
  runtime:
    name: srt-qwen3-8b
  engine:
    minReplicas: 1
    maxReplicas: 1
  placement:
    policy: ClusterAffinity
    mode: All
    clusterAffinity:
      - matchFields:
          - key: metadata.name
            operator: In
            values: [cluster-a, cluster-b]
```

Placement writes a derived InferenceService on each workload cluster that it chooses, and reports in the source's `status.placement` where the service runs. [`kubectl ome placement status`](../../reference/kubectl-ome/placement.md#status) shows it. Before you apply a service like this one:

- Give each workload cluster what the copy needs: the namespace `prod`, the [ClusterBaseModel](../../concepts/models/base-models.md) `qwen3-8b` and the [ClusterServingRuntime](../../concepts/runtimes/serving-runtimes.md) `srt-qwen3-8b`. The workload clusters serve with their own models and runtimes.
- Run the service on [OMENative](../../concepts/omenative/overview.md). Placement doesn't place a service on a workload cluster where its engine, or any other component, resolves to another deployment mode, so set `spec.deploymentMode: OMENative`, as the example does, unless the runtime already makes the components OMENative. The source's `PlacementBackendReady` condition reports the check: `True` with the reason `OMENativeResolved`, or `False` with `UnsupportedPlacementBackend` when a component resolves to another deployment mode on a cluster.
- For a service that references an [AutoscalerPolicy](../../concepts/serving/autoscaler-policy.md) or a [RolloutPolicy](../../concepts/rollouts-and-traffic/rollout-policy.md), label the workload clusters that can resolve it. See [Multi-cluster placement](../../concepts/serving/autoscaler-policy.md#multi-cluster-placement) on the Autoscaler policies page.

## Routing and the global endpoint

With routing on, which takes the control-plane value `ome.multicluster.config.routing.enabled: true`, OME writes a [TrafficMap](../../concepts/rollouts-and-traffic/traffic-map.md) for each placed InferenceService, with the same name and namespace. Each entry is a workload cluster that serves the service, with the service's endpoint there and a weight: the cluster's share of the requests, worked out from the replicas that can serve there. Capacity factors, capacity polls, routing health probes and drains change the weights, as [How OME sets the weights](../../concepts/rollouts-and-traffic/traffic-map.md#how-ome-sets-the-weights) explains.

A publisher writes the weights into your gateway. The built-in one writes a Gateway API HTTPRoute on the control-plane cluster, so that one hostname splits the service's requests across the workload clusters. See [Publish a global endpoint](publish-a-global-endpoint.md).

## Quota

Quota stays per workload cluster. Placement gives the components of each copy the Kueue queue that the source's `ome.io/local-queue` annotation names, or else the one in the control-plane value `ome.multicluster.config.placement.localQueue`, and the workload cluster's Kueue admits them against that queue's quota. With neither, the copies carry no queue label, and Kueue doesn't hold them back.

`SplitByCapacity` divides a service's replicas by the accelerator capacity that the [quota manager](../operate-ome/accelerator-quota.md) reports for each workload cluster.

Fleet-wide quota builds on that. The quota manager's `management` mode holds one quota tree for the whole fleet on the control-plane cluster, projects each workload cluster's share onto that cluster — where the cluster's own quota manager turns it into Kueue queues — and reports each cluster's state in the status of the AcceleratorQuotas. [Project quota across clusters](../operate-ome/project-quota-across-clusters.md) sets it up.

## Learning path

### Understand

- [Traffic map](../../concepts/rollouts-and-traffic/traffic-map.md): how routing works out each workload cluster's share of a service's requests, and what the TrafficMap's [conditions](../../concepts/rollouts-and-traffic/traffic-map.md#conditions) mean. Its placement sections are [Placement is fixed at create](../../concepts/rollouts-and-traffic/traffic-map.md#placement-is-fixed-at-create), [How a Split placement divides the replicas](../../concepts/rollouts-and-traffic/traffic-map.md#how-a-split-placement-divides-the-replicas) and [A placement move drains a cluster first](../../concepts/rollouts-and-traffic/traffic-map.md#a-placement-move-drains-a-cluster-first).
- [What the control-plane role turns off](../../reference/operate-ome/controller-manager-flags.md#what-the-control-plane-role-turns-off): the controllers and the webhook that don't run on the control-plane cluster.
- The API reference for [WorkloadCluster](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster), [PlacementSpec](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-PlacementSpec) and [TrafficMap](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-TrafficMap).

### Set up

- [Set up multi-cluster serving](set-up-multi-cluster.md): turn on the control-plane role, and register the workload clusters.
- [Controller manager flags](../../reference/operate-ome/controller-manager-flags.md#multi-cluster): the multi-cluster flags and the Helm values that set them, among them exec credential plugins and the control plane's ID.
- [Turn on routing](../../concepts/rollouts-and-traffic/traffic-map.md#turn-on-routing): have OME write a TrafficMap for each placed InferenceService.
- [Publish a global endpoint](publish-a-global-endpoint.md): give each placed service one hostname, through a Gateway API HTTPRoute.
- [Opt in to capacity-based placement](../operate-ome/configure-the-controller.md#opt-in-to-capacity-based-placement): let services use `SplitByCapacity`.

### Use

- [Placement](#placement), on this page: place an InferenceService on the workload clusters.
- [Weight traffic for heterogeneous clusters](weight-traffic-for-heterogeneous-clusters.md): give a workload cluster whose replicas serve more requests a larger share, with capacity factors.
- [Configure routing health probes](routing-health-probes.md): take the traffic away from a workload cluster whose endpoint stops answering.
- [Tune routing capacity polling](tune-routing-capacity-polling.md): cap a workload cluster's weight at what its endpoint reports it can serve.
- [Drain a workload cluster](drain-a-workload-cluster.md): hold a workload cluster at weight 0 for maintenance, with `kubectl ome traffic drain`.
- [Multi-cluster placement](../../concepts/serving/autoscaler-policy.md#multi-cluster-placement) on the Autoscaler policies page: what a workload cluster needs before placement sends it a service that references a policy.
- [Multi-cluster placement annotations](../../reference/api/labels-and-annotations.md#multi-cluster-placement): the annotations of a placed InferenceService and of its copies, with the [WorkloadCluster labels](../../reference/api/labels-and-annotations.md#workloadcluster-labels).

### Operate

- [Notice a lost workload cluster sooner](../operate-ome/configure-the-controller.md#notice-a-lost-workload-cluster-sooner): how often OME checks each workload cluster, and how long it waits before it disconnects one.
- [Retry a failed member read within a placement pass](../operate-ome/configure-the-controller.md#retry-a-failed-member-read-within-a-placement-pass): read a derived copy again after a transient failure.
- [Pace a placed service's status refresh](../operate-ome/configure-the-controller.md#pace-a-placed-services-status-refresh): how soon a change on a workload cluster reaches the source's status.
- [Watch placement in the controller's metrics](../operate-ome/metrics.md#watch-placement-in-the-controllers-metrics) and [Watch the TrafficMap in the controller's metrics](../operate-ome/metrics.md#watch-the-trafficmap-in-the-controllers-metrics): dashboard and alert on placement and routing fleet-wide.
- [How quotas work](../operate-ome/accelerator-quota.md#how-quotas-work) and [Project quota across clusters](../operate-ome/project-quota-across-clusters.md): the quotas on each cluster, and the fleet-wide `management` mode that projects each cluster's share onto it.

### Troubleshoot

- [`kubectl ome cluster`](../../reference/kubectl-ome/cluster.md): whether OME reports each WorkloadCluster as Ready. [Troubleshooting](set-up-multi-cluster.md#troubleshooting) in Set up multi-cluster serving covers a cluster that isn't.
- [`kubectl ome placement`](../../reference/kubectl-ome/placement.md): where an InferenceService is placed, the registered workload clusters, and its routing table. [`kubectl ome status`](../../reference/kubectl-ome/status.md#placement) shows the placement next to the rest of the service's status.
- [`kubectl ome traffic`](../../reference/kubectl-ome/traffic.md): a service's routes and weights, and the drain commands.
- [`kubectl ome get`](../../reference/kubectl-ome/get.md#workloadclusters-columns): list the WorkloadClusters, and the [TrafficMaps](../../reference/kubectl-ome/get.md#trafficmaps-columns).
- [`kubectl ome quota`](../../reference/kubectl-ome/quota.md): the AcceleratorQuota tree, and what the quota manager reports for it.
- [Why a cluster's weight is zero](../../concepts/rollouts-and-traffic/traffic-map.md#why-a-clusters-weight-is-zero), [Staleness checks](../../concepts/rollouts-and-traffic/traffic-map.md#staleness-checks) and [When the map stops updating](../../concepts/rollouts-and-traffic/traffic-map.md#where-it-comes-from): what to check when a TrafficMap doesn't route as you expect.
- The troubleshooting sections of [Publish a global endpoint](publish-a-global-endpoint.md#troubleshooting), [Configure routing health probes](routing-health-probes.md#troubleshooting), [Drain a workload cluster](drain-a-workload-cluster.md#troubleshooting), [Weight traffic for heterogeneous clusters](weight-traffic-for-heterogeneous-clusters.md#troubleshooting) and [Tune routing capacity polling](tune-routing-capacity-polling.md#troubleshooting).
