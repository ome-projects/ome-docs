---
title: Controller manager flags
description: Look up the OME controller manager's command-line flags, their defaults and the ome-resources Helm values that set them.
---

The OME controller manager reads these flags from the `manager` container of the `ome-controller-manager` Deployment when it starts. The `ome-resources` chart always passes a few of them, and sets many others from Helm values. To change a flag, see [Configure the controller](../../guides/operate-ome/configure-the-controller.md).

Default is what the manager uses without the flag. The Helm value column names the `ome-resources` value that sets the flag, with the chart's default in parentheses. None means that you set the flag with a patch: see [Flags without a Helm value](#flags-without-a-helm-value).

## Servers and metrics

| Flag | Default | Helm value | Description |
| --- | --- | --- | --- |
| `--webhook` | `false` | None. The chart always passes it. | Runs the admission webhook server. |
| `--webhook-only` | `false` | None | Serves the admission webhooks and runs no controller, so a manager outside a serving control plane can validate OME manifests. It requires `--webhook` and no `--leader-elect`: otherwise the manager exits at startup with `webhook-only mode requires --webhook and disabled leader election`. Every admission webhook registers except the [BenchmarkJob](../../concepts/serving/benchmarks.md) validator. |
| `--strict-split-plans` | `false` | None | Makes the Split plan validator — the InferenceService webhook a manager with `--multicluster-role=control-plane` serves, which checks each [Split placement](../../concepts/rollouts-and-traffic/traffic-map.md#how-a-split-placement-divides-the-replicas) against the registered [WorkloadClusters](../api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster) — refuse every Split service that the placement planner would not fully place, so a webhook-only manager can pre-check manifests instead of gating live writes. By default the validator admits unassigned replicas, which registering a matching cluster later clears, admits a Split service when no WorkloadCluster is registered, skips the plan check for an update whose spec didn't change, and keeps accepting edits to a service the planner already holds. With the flag it refuses all of them: it plans every Split service, unchanged specs included, refuses unassigned replicas and edits to a held service, and refuses a Split service with no registrations with `no WorkloadCluster is registered to divide this Split service's replicas across`. A failed read of the registrations still admits the service, with a warning. Requires `--webhook-only`: otherwise the manager exits at startup with `--strict-split-plans requires --webhook-only`. |
| `--validate-control-plane-sources` | `false` | None | Checks each InferenceService with the rules of [the InferenceService validator that the control-plane role turns off](#what-the-control-plane-role-turns-off) that need no model or runtime catalog, so a webhook-only control plane can check services before placement sends them to the workload clusters. The Split plan validator runs these rules first, on every service whatever its placement mode, and their refusal stands without a plan. They read the spec alone: they skip the model and runtime lookups, the live [InferenceReplica](../api/ome.v1beta1.md#ome-io-v1beta1-InferenceReplica) reads and the per-cluster checks that need post-split replica counts, and they keep the control plane's policy settings, such as whether the [AutoscalerPolicy](../../concepts/serving/autoscaler-policy.md) and [RolloutPolicy](../../concepts/rollouts-and-traffic/rollout-policy.md) CRDs are installed. Requires `--webhook-only` and `--multicluster-role=control-plane`: otherwise the manager exits at startup with `--validate-control-plane-sources requires --webhook-only and --multicluster-role=control-plane`. |
| `--webhook-port` | `9443` | None | The port of the webhook server. The chart's webhook Service expects 9443. |
| `--webhook-cert-dir` | Empty | None | The directory with the webhook server's `tls.crt` and `tls.key`. Empty uses controller-runtime's certificate directory, `/tmp/k8s-webhook-server/serving-certs`, where the chart mounts the webhook certificate. It applies whenever the webhook server runs, with or without `--webhook-only`. |
| `--health-probe-addr` | `:8081` | None | The address of the `/healthz` and `/readyz` endpoints. The chart's probes expect port 8081. |
| `--enable-http2` | `false` | None | Serves HTTP/2 on the metrics and webhook servers. |
| `--metrics-bind-address` | `:8080` | None. The chart always passes `:8080`. | The address of the metrics endpoint. `0` turns the endpoint off. The chart's metrics Service expects port 8080. |
| `--metrics-secure` | `false` | None | Serves the metrics endpoint over HTTPS. |
| `--pprof-bind-address` | Empty | `ome.controller.pprofBindAddress` (`""`) | The address of the `net/http/pprof` endpoint, which serves CPU and heap profiles of the live manager. Empty or `0` turns the endpoint off, and the chart passes the flag only when the value is set. Bind it to loopback, such as `127.0.0.1:6060`, so the profiles are reachable only through `kubectl port-forward`, never through a Service. |

## Leader election

| Flag | Default | Helm value | Description |
| --- | --- | --- | --- |
| `--leader-elect` | `false` | None. The chart always passes it. | Elects a leader among the replicas, so that only one of them reconciles. |
| `--leader-election-namespace` | `ome` | None | The namespace of the leader-election Lease. |
| `--leader-elect-lease-duration` | `15s` | `ome.controller.leaderElection.leaseDuration` (`60s`) | Since v1.3. How long the Lease stays valid after its last renewal. [Lease timing](../../guides/operate-ome/configure-the-controller.md#lease-timing) gives the rules for the three timing flags. |
| `--leader-elect-renew-deadline` | `10s` | `ome.controller.leaderElection.renewDeadline` (`40s`) | Since v1.3. How long the leader retries a failed renewal before it gives up leadership and exits. |
| `--leader-elect-retry-period` | `2s` | `ome.controller.leaderElection.retryPeriod` (`8s`) | Since v1.3. The time between renewal attempts, and how often a standby checks the Lease. |

## Reconcile throughput {since=v1.3}

| Flag | Default | Helm value | Description |
| --- | --- | --- | --- |
| `--inferenceservice-max-concurrent-reconciles` | `1` | `ome.controller.inferenceServiceMaxConcurrentReconciles` (`4`) | How many InferenceServices the manager reconciles in parallel. See [Tune reconcile throughput](../../guides/operate-ome/configure-the-controller.md#tune-reconcile-throughput). |
| `--inferencereplica-max-concurrent-reconciles` | `1` | `ome.controller.inferenceReplicaMaxConcurrentReconciles` (`4`) | How many InferenceReplicas the manager reconciles in parallel. |
| `--kube-api-qps` | `20` | `ome.controller.kubeAPIQPS` (`100`) | The most requests per second that each API client of the manager sends. The manager has a client per resource type. The default of 20 comes from controller-runtime, and `0` keeps it: you can't turn the limit off. |
| `--kube-api-burst` | `30` | `ome.controller.kubeAPIBurst` (`200`) | How many requests each API client can send at once before the `--kube-api-qps` rate applies. The default of 30 comes from controller-runtime, and `0` keeps it. The two flags are independent: set one, and the other keeps its default. |

## Controllers

| Flag | Default | Helm value | Description |
| --- | --- | --- | --- |
| `--config-cache-ttl` | `30s` | `ome.controller.configCacheTTL` (`"30s"`) | Since v1.3. How long the manager caches the `inferenceservice-config` ConfigMap. `0` turns the cache off. See [Set the cache TTL](../../guides/operate-ome/configure-the-controller.md#set-the-cache-ttl). |
| `--accelerator-resources` | Every Component | `ome.controller.quotaAcceleratorResources` (`nvidia.com/gpu`, `google.com/tpu`), not `acceleratorResources` | Since v1.3. The comma-separated resource names that send a Component through quota admission when its pods request one. Match the same flag on `ome-quota-manager`. See [Set accelerator quotas](../../guides/operate-ome/accelerator-quota.md). |
| `--enable-inferencereplica-controller` | `true` | None | Since v1.3. Runs the InferenceReplica controller, which creates and updates the pods of [OMENative](../../concepts/omenative/overview.md) services. |
| `--runtime-revision-retention` | `0` | `ome.controller.runtimeRevision.retention` (`10`) | How many revisions of each runtime name the manager keeps, newest first, even when no InferenceService uses them. Garbage collection runs only when this flag and `--runtime-revision-grace-period` are both positive: otherwise the manager keeps every revision, and its startup log says `Runtime-revision GC does not run and every ControllerRevision is kept`. See [Tune runtime-revision garbage collection](../../guides/operate-ome/configure-the-controller.md#tune-runtime-revision-garbage-collection). |
| `--runtime-revision-grace-period` | `0s` | `ome.controller.runtimeRevision.gracePeriod` (`"24h"`) | How long the manager waits before it deletes a revision that it no longer keeps. Zero turns garbage collection off, as for `--runtime-revision-retention`. |
| `--runtime-revision-resync` | `0s` | `ome.controller.runtimeRevision.resync` (`"5m"`) | The longest gap between two garbage collection passes. A pass runs when a revision or an InferenceService changes; this interval schedules one when nothing does, so a grace period that ends between events doesn't wait for the next one. With zero, passes run on events alone, and the startup log says `Runtime-revision GC runs on ControllerRevision and InferenceService events only: --runtime-revision-resync is not set`. |

## Logging

| Flag | Default | Helm value | Description |
| --- | --- | --- | --- |
| `--zap-encoder` | `json` | None. The chart always passes `console`. | The log format: `json` or `console`. |
| `--zap-log-level` | `info` | None | The lowest level that's logged: `debug`, `info`, `error`, `panic`, or an integer above 0 for more verbose levels. |
| `--zap-stacktrace-level` | `error` | None | The lowest level that logs a stack trace: `info`, `error` or `panic`. |
| `--zap-time-encoding` | `rfc3339` | None | The timestamp format: `epoch`, `millis`, `nanos`, `iso8601`, `rfc3339` or `rfc3339nano`. |
| `--zap-devel` | `false` | None | Uses development defaults: the `console` format, the `debug` level, and stack traces from the `warn` level. |

## Multi-cluster {since=v1.3}

!!! note "Alpha"
    Multi-cluster is alpha and still in development. These flags and their behavior can change between releases.

Multi-cluster is off by default. The chart passes these flags only when `ome.multicluster.enabled` is `true`. See [Configure routing health probes](../../guides/multi-cluster/routing-health-probes.md) and [Drain a workload cluster](../../guides/multi-cluster/drain-a-workload-cluster.md).

| Flag | Default | Helm value | Description |
| --- | --- | --- | --- |
| `--enable-multicluster` | `false` | `ome.multicluster.enabled` (`false`) | Runs the multi-cluster controllers, such as the WorkloadCluster registry. |
| `--multicluster-role` | Empty | `ome.multicluster.role` (`""`) | `control-plane` makes this manager place InferenceServices on workload clusters instead of running their pods, and implies `--enable-multicluster`. It also turns off the local controllers and one webhook: see [What the control-plane role turns off](#what-the-control-plane-role-turns-off). With it, the chart requires `ome.multicluster.config.placement.memberOperatorNamespace`, the namespace OME runs in on the workload clusters, and refuses to render without it: see [Opt in to capacity-based placement](../../guides/operate-ome/configure-the-controller.md#opt-in-to-capacity-based-placement). Leave it empty on other clusters. |
| `--allow-exec-credentials` | `false` | `ome.multicluster.execCredentials.enabled` (`false`) | Lets WorkloadCluster kubeconfigs run an exec credential plugin in the manager pod. The plugin's binary has to be in the manager image. |
| `--exec-credential-allowed-commands` | `aws,gke-gcloud-auth-plugin,kubelogin` | `ome.multicluster.execCredentials.allowedCommands` (`aws,gke-gcloud-auth-plugin,kubelogin`) | The plugin commands that `--allow-exec-credentials` allows, comma-separated. A name allows that command from the `PATH`, and an absolute path allows only that binary. |
| `--placement-control-plane-id` | Empty | `ome.multicluster.placementControlPlaneID` (`""`) | The identity that this control plane stamps on the InferenceServices that it creates on workload clusters. Give each control plane its own when several share a workload cluster. |

### What the control-plane role turns off

A control-plane cluster owns no models, runtimes or workloads: those live on the workload clusters. With `--multicluster-role=control-plane`, the manager runs the multi-cluster controllers, such as the WorkloadCluster registry and the placement controller that copies InferenceServices onto the workload clusters, and none of these:

- The InferenceService controller. On this cluster, the placement controller owns InferenceServices.
- The InferenceReplica controller, even when `--enable-inferencereplica-controller` is `true`.
- The [BaseModel](../../concepts/models/base-models.md), ClusterBaseModel, [BenchmarkJob](../../concepts/serving/benchmarks.md) and [ServingRuntime](../../concepts/runtimes/serving-runtimes.md) controllers, and runtime-revision garbage collection.
- The [AcceleratorClass](../../concepts/runtimes/accelerator-classes.md) controller, whose discovery reads the local cluster's nodes.
- The [AutoscalerPolicy](../../concepts/serving/autoscaler-policy.md) and [RolloutPolicy](../../concepts/rollouts-and-traffic/rollout-policy.md) status controllers.
- One webhook: the InferenceService validator, whose runtime selection needs the runtimes and models of the cluster that serves. The copies that placement makes are validated by the workload clusters' own webhooks, against their catalogs.

The manager's startup log says what the role disables, in lines such as `control-plane role: BaseModel/ClusterBaseModel/ServingRuntime/RuntimeRevisionGC controllers disabled` and `control-plane role: BenchmarkJob controller disabled`.

!!! warning "Admission doesn't mean a controller runs"
    The role turns off controllers, not their webhooks: apart from the InferenceService validator, every admission webhook still runs. So a valid BenchmarkJob created on the control-plane cluster passes admission and is never reconciled: `kubectl get benchmarkjob` shows an empty `STATUS` column, since only the controller sets the status, and a search of the manager's logs for the job's name finds nothing. The `control-plane role: BenchmarkJob controller disabled` startup line is the only trace. The same goes for models and runtimes: create them, and run benchmarks, on the workload clusters that serve.

## Flags without a Helm value

To set a flag whose Helm value is None, patch the arguments of the `manager` container, as [Configure the controller](../../guides/operate-ome/configure-the-controller.md#flags-without-a-helm-value) shows. A later `helm upgrade` can remove a patched flag, so check your flags after each upgrade.

## Related pages

- [Configure the controller](../../guides/operate-ome/configure-the-controller.md): set a flag, and tune leader election, reconcile throughput and the config cache.
- [Collect metrics](../../guides/operate-ome/metrics.md): scrape the manager's metrics endpoint.
- [Set accelerator quotas](../../guides/operate-ome/accelerator-quota.md): the quota admission that `--accelerator-resources` scopes.
- [Runtime revisions and pinning](../../concepts/runtimes/runtime-revisions.md): the revisions that the garbage collection flags keep.
