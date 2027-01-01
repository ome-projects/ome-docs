---
title: Share Hugging Face artifacts
description: Keep one downloaded copy of a Hugging Face snapshot per node and share it across BaseModels and ClusterBaseModels with downloadPolicy ReuseIfExists.
since: v1.3
---

Set `storage.downloadPolicy: ReuseIfExists` on models that serve the same Hugging Face snapshot, such as a [ClusterBaseModel](../../concepts/models/base-models.md) and the BaseModels that teams create in their namespaces. A node then keeps one copy of the snapshot instead of one per model. The [model agent](model-agent.md) downloads it once, links each model's `path` to it, and deletes it when no model uses it. In the steps, a ClusterBaseModel and a BaseModel share `Qwen/Qwen2.5-7B-Instruct`, and you check the shared copy on a node.

<div class="prerequisites" markdown>

- OME installed from the `ome-resources` chart in the namespace `ome`, and `kubectl` access to the cluster, with permission to run `kubectl exec` in `ome`. See [Install OME](../../getting-started/install.md).
- The model agent turned on, as [Run the model agent](model-agent.md#step-1-turn-on-the-agent) describes. Since v1.3, the chart installs it only when you set `modelAgent.enabled: true`. On v1.2.2, the chart always installs it.
- Nodes that run the agent and can reach Hugging Face, with room for one copy of `Qwen/Qwen2.5-7B-Instruct`, which needs no token. The examples use three GPU nodes: `gpu-node-1`, `gpu-node-2` and `gpu-node-3`.
- The namespace `llama-demo`.

</div>

## How sharing works

The default policy, `AlwaysDownload`, puts a copy of the files in each model's `path`. See [DownloadPolicy](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-DownloadPolicy) in the API reference.

A snapshot is a Hugging Face repository at one commit. A node resolves the revision after `@` in an `hf://` URI, `main` by default, to its commit. Models that resolve to the same repository and commit share a copy, and so can [OCI mirrors](#share-oci-mirrors-of-hugging-face-snapshots) of that snapshot. Models with other sources ignore `downloadPolicy`.

A [TensorRT-LLM model](model-agent.md#tensorrt-llm-models) — `modelFormat.name: tensorrtllm` — doesn't share, whatever its `downloadPolicy`. The agent gives it a copy of its own at its `path`: an `hf://` model downloads the whole snapshot, and an OCI mirror downloads only the objects built for its node's GPU. The model becomes `Ready` all the same, so only the missing link at its `path` shows that it isn't sharing. Only a serving model is excluded: a model's type is `Serving` unless `additionalMetadata.type` in its spec sets another value, and a TensorRT-LLM model with another type shares like any other model.

Keep the `path` of shared models inside the models root, which is `modelAgent.hostPath` in the chart, `/mnt/data/models` by default. Models inside the root all use one copy on a node, and a ClusterBaseModel outside it fails. With the paths directly under the root, as in the steps, the copy is in `<models root>/_artifacts/<repository>/<commit>`.

The agent checks the copy against the commit's list of files on Hugging Face after a download and after it restarts, and downloads damaged or missing files again, unless [a link it has no record of](#losing-the-nodes-records) still points to the copy. During a repair, the models that use the copy are `Failed` on the node, and the agent restores their state when it finishes. If Hugging Face stays unreachable for 30 minutes after an agent restart, the models that use the copy fail on that node, even with a pinned commit. Restart the agent pod on the node once Hugging Face is back.

A download that stops partway, for example because the agent pod was replaced or evicted mid-download, doesn't fail the models that use the copy. Their state on the node stays `Updating`, and the next model task that needs the snapshot — usually as the new agent pod processes the node's models again — deletes the partial files and downloads the snapshot from the start. Only a download that ends in an error makes the models `Failed`, as in [Troubleshooting](#a-model-is-failed-on-a-node); an interruption never does, including [a delete that cancels the download](model-agent.md#how-a-delete-stops-a-download).

When you delete a model, or it stops selecting a node, the agent on that node removes the model's link. It keeps the link when another model has the same `path`, or when the model has the [reserve label](configure-model-artifact-retention.md#step-1-keep-a-models-files-with-modelsomereserve-model-artifact) `models.ome/reserve-model-artifact: "true"`. The agent deletes the shared copy once no model uses it and no link to it is left under the models root. A later model with the same snapshot reuses a copy that the agent kept.

A partial copy whose download never finished goes the same way once no model waits for it. Deleting the model deletes the partial copy and the model's records with it: the agent cleans up at the `path` and snapshot from before the interruption, so changing the model's spec first doesn't strand the files. A model that stopped selecting the node while no agent ran isn't missed: the agent finds the unfinished download when it starts and removes the partial copy and the model's records, with `Resuming shared artifact cleanup for ineligible model` in its log. When another model's download of the same snapshot is pending on the node, the agent keeps the files for it.

The cleanup itself can also stop partway, for example when the agent pod is replaced or evicted between removing the model from the copy's records and removing the files. Nothing is stranded: the records update that removes the model and the copy's references to each other also writes a cleanup receipt — the snapshot, the copy's directory, the model's `path` and the copy's state from before the deletion — and the receipt owns the work that remains. The model's next task on the node, usually the delete task sent again as the new agent pod processes the node's models, finishes the cleanup from the receipt; even the download task of a model you recreate with the same name finishes it before downloading. [A finalizer](../../concepts/models/base-models.md#deleting-a-model) keeps the model until each node's agent reports it removed, so a `kubectl delete` caught mid-cleanup returns after the next pass instead of hanging, and a half-present copy under `_artifacts` needs nothing from you.

A resumed cleanup deletes nothing that gained a user while it waited: when another model linked its `path` to the copy, or a model now has the deleted model's `path`, the agent keeps the copy and the links in use, and the copy's record ends in its state from before the deletion instead of half-deleted. A cleanup step that fails is retried, with `Shared artifact <key> needs retry:` and the cause in the agent's log: the agent doesn't fail the copy or the deletion, and tries again on the model's next task. A restart doesn't treat the half-deleted copy as damaged either: the receipt keeps ownership until the cleanup completes.

!!! tip "Pin the commit"
    Nodes resolve `main` whenever they process a model, including after the agent restarts. Once `main` moves, models that a node processes again switch to the new commit, and the node downloads it. To keep your models on one snapshot, put the commit in the URI, as in `hf://Qwen/Qwen2.5-7B-Instruct@<commit>`.

### Restoring an evicted model

[Evicting a model's weights](../../concepts/models/base-models.md#evict-a-models-weights) treats a shared copy the way deleting the model does: the node drops the model's link, and keeps every file that another model, in any namespace, still uses. To restore the model, remove the `ome.io/artifact-residency` annotation and put a new value in the `ome.io/artifact-rehydration-id` annotation, which names the restoration request. On a node where the copy survived, the restore downloads nothing: the agent links the model's `path` to the copy again, records the link, and trusts the copy as it stands. It confirms that the node records the copy `Ready` and that the link is in place, but doesn't validate the copy's files — the same for an `hf://` model and an [OCI mirror](#share-oci-mirrors-of-hugging-face-snapshots) — and it needs no [download worker](model-agent.md#workers-and-queues). Only the restart check still runs: an agent that just started checks the copy once before any restore of it reports, and a restoration request neither skips nor repeats that check.

The node publishes the restore in a fixed order: the model's entry in [the node's ConfigMap](model-agent.md#step-3-check-where-a-model-is-ready) turns `Ready` first, recording the request's value, and only then does the model's `Ready` label return. So once the label is back, the entry already says which request it answered. After a restore with `ome.io/artifact-rehydration-id: restore-1`:

```bash
kubectl get configmap gpu-node-1 -n ome \
  -o jsonpath='{.data.clusterbasemodel\.qwen2-5-7b-instruct}' | jq '{status, artifactRehydrationID}'
```

```output
{
  "status": "Ready",
  "artifactRehydrationID": "restore-1"
}
```

Before the entry turns `Ready`, and again before the label, the agent re-reads the model and the node, and a stale attempt publishes nothing: the request's value or the model's UID changed, the source, `path` or placement changed, the eviction annotation is back, or the node is being deleted or stopped matching the model. As with eviction, an edit mid-restore makes the node start over against the current spec. An eviction whose cleanup stopped partway doesn't block the restore either: the restore task finishes the cleanup receipt's work first, then re-attaches, or downloads when the files went with it.

When the eviction deleted the copy, because the model was its last user, there's nothing to re-attach: the node downloads the snapshot into `_artifacts` again, checks the downloaded files as after any download, and links the model's `path` to it. A restore repairs a surviving copy only when the node's records already call for it — the copy isn't recorded `Ready` — or when you pair the request with a [repair annotation](../../reference/api/labels-and-annotations.md#basemodel-annotations) or a source change: the agent then checks the copy's files and downloads damaged ones again. A new request alone never rewrites a `Ready` copy.

A repair during a restore never overwrites files that anything outside the node's records still reads. The recorded models that share the copy don't block it: the agent takes back the `Ready` it reported for them before it replaces a file — when taking it back fails, nothing is replaced — and reports them `Ready` again when it finishes. Everything else blocks it: another model whose `path` or recorded files overlap the copy, or a link the records don't know, makes the agent refuse, with `cannot repair Shared bytes used by another model` in its log as the task's failure or a retry's cause, and every file and link stays.

A restore also refuses the model's own `path` while files that aren't the link sit there: an `hf://` model fails on the node with `Shared restoration cannot adopt a resident Direct path`, rather than quietly keeping them as [a copy of its own](#a-model-has-a-copy-of-its-own). Remove the files, or move the model to a new `path`. An `oci://` mirror isn't refused: it falls back to a copy of its own.

### Losing the node's records

Which model uses which copy is part of the node's records: the agent keeps them in the node's ConfigMap from [Step 3 of Run the model agent](model-agent.md#step-3-check-where-a-model-is-ready), under keys that start with `artifact.huggingface.`. OME deletes that ConfigMap when the node is removed from the cluster. So a node that went away during maintenance and rejoined with its model disk intact still has its shared copies, but no records of them.

The agent doesn't download those snapshots again. A model's task that finds the copy's directory, or the model's `path` still linked to it, checks the retained files against the commit's list. When they match, the agent adopts the copy as it is: it downloads no file, restores the copy and the model's link, and the node's other models come back the same way, each through its own task — the agent never guesses a model from a link's name. A model that was deleted while the records were gone isn't restored.

When the check finds damaged or missing files instead, the agent refuses to replace them: the links that point at the copy are no longer in its records, and it won't overwrite files that users it doesn't know may read. The models fail on the node with `has unrecorded child symlinks; refusing to replace files`, and the files and the links all stay. The same protection holds during any repair when a link outside the records points at the copy, such as one made by hand. Restore the damaged files — the one case where you change `_artifacts` yourself, for example by copying the files from the copy on another node — and restart the agent pod: a check that passes restores the models, even when the unrecorded link remains.

## Step 1: Share a Hugging Face snapshot

Define a ClusterBaseModel and a BaseModel with the same source and `downloadPolicy: ReuseIfExists`. Their paths are directly under the chart's models root, `/mnt/data/models`. If you changed `modelAgent.hostPath`, use that directory instead.

```yaml title="models.yaml"
apiVersion: ome.io/v1beta1
kind: ClusterBaseModel
metadata:
  name: qwen2-5-7b-instruct
spec:
  storage:
    storageUri: hf://Qwen/Qwen2.5-7B-Instruct
    path: /mnt/data/models/qwen2-5-7b-instruct
    downloadPolicy: ReuseIfExists
---
apiVersion: ome.io/v1beta1
kind: BaseModel
metadata:
  name: qwen2-5-7b-instruct
  namespace: llama-demo
spec:
  storage:
    storageUri: hf://Qwen/Qwen2.5-7B-Instruct
    path: /mnt/data/models/llama-demo-qwen2-5-7b-instruct
    downloadPolicy: ReuseIfExists
```

Create them:

```bash
kubectl apply -f models.yaml
```

```output
clusterbasemodel.ome.io/qwen2-5-7b-instruct created
basemodel.ome.io/qwen2-5-7b-instruct created
```

On each node, the model that the agent processes first downloads the snapshot into `/mnt/data/models/_artifacts`. The other model waits for the download, then links its `path` to the copy without downloading.

!!! warning "Downloads that take over 30 minutes"
    A model waits at most 30 minutes for another model's download of the same snapshot, and then fails on that node. For a large model, create one model first, and the others once it's `Ready` on every node.

Wait until both models are `Ready` on every node. Their labels on the nodes show it:

```bash
kubectl get nodes -o 'custom-columns=NODE:.metadata.name,CLUSTERBASEMODEL:.metadata.labels.models\.ome\.io/clusterbasemodel\.qwen2-5-7b-instruct,BASEMODEL:.metadata.labels.models\.ome\.io/llama-demo\.basemodel\.qwen2-5-7b-instruct'
```

```output
NODE         CLUSTERBASEMODEL   BASEMODEL
gpu-node-1   Ready              Ready
gpu-node-2   Ready              Ready
gpu-node-3   Ready              Ready
```

## Step 2: Check the shared copy on the node

Read the files on `gpu-node-1` through its agent pod, which mounts the models root at the same path as the node. Find the pod:

```bash
kubectl get pods -n ome -l app.kubernetes.io/component=ome-model-agent-daemonset \
  --field-selector spec.nodeName=gpu-node-1 -o name
```

```output
pod/ome-model-agent-daemonset-4xkqz
```

Read the links at the paths of the two models:

```bash
kubectl exec -n ome ome-model-agent-daemonset-4xkqz -- \
  readlink /mnt/data/models/qwen2-5-7b-instruct /mnt/data/models/llama-demo-qwen2-5-7b-instruct
```

```output
_artifacts/Qwen/Qwen2.5-7B-Instruct/<commit>
_artifacts/Qwen/Qwen2.5-7B-Instruct/<commit>
```

Both paths are links, relative to `/mnt/data/models`, to the same directory. `<commit>` stands for the commit that `main` pointed to when the node resolved it. Serving pods mount the model's `path`, and read the shared files through the link.

Don't create, change or delete anything in `_artifacts`, or in the agent's [`.hf-artifact-locks` directories](model-agent.md#hf-artifact-locks), which sit next to it and next to the `path` of every `hf://`, `oci://` and `modelpack://` model, shared or not.

## Move an existing model onto the shared copy

A node links a model's `path` to the shared copy only when nothing is at that `path` yet. So when you set `ReuseIfExists` on a model that's already on the nodes, change its `path` in the same edit. The nodes link the new `path` to the shared copy, and download the copy first where they have none. Check the new `path` with the `readlink` command from [Step 2](#step-2-check-the-shared-copy-on-the-node). Serving pods can keep mounting the old `path` for hours. To move them to the new `path`, change each InferenceService that serves the model, for example by adding an annotation. Once no serving pod mounts the old `path`, delete its files through the agent pod on each node, as [Keep downloaded model files](configure-model-artifact-retention.md#clean-up) shows.

After an upgrade from v1.2.2, the models that shared files through `ReuseIfExists` get copies of their own the next time a node processes them. Move them the same way.

## Share OCI mirrors of Hugging Face snapshots

An `oci://` model whose objects mirror a Hugging Face snapshot can share the snapshot's copy with `hf://` models and other mirrors. Name the snapshot in two annotations on the model, and end the object path in `storageUri` with `<hf-model-id>/<hf-model-sha>`:

| Annotation | Value |
| --- | --- |
| `hf-model-id` | The Hugging Face model ID, such as `meta-llama/Llama-3.1-8B-Instruct`. |
| `hf-model-sha` | The snapshot's full 40-character commit, not a branch or tag. |

Set `path` and `downloadPolicy: ReuseIfExists` too:

```yaml title="mirror.yaml"
apiVersion: ome.io/v1beta1
kind: ClusterBaseModel
metadata:
  name: llama-3-1-8b-instruct
  annotations:
    hf-model-id: meta-llama/Llama-3.1-8B-Instruct
    hf-model-sha: 0e9e39f249a16976918f6564b8830bc894c89659
spec:
  storage:
    storageUri: oci://n/mytenancy/b/model-mirror/o/hf-models/meta-llama/Llama-3.1-8B-Instruct/0e9e39f249a16976918f6564b8830bc894c89659
    path: /mnt/data/models/llama-3-1-8b-instruct
    downloadPolicy: ReuseIfExists
```

The agent trusts the annotations, and checks the files against object storage, not Hugging Face. So name the snapshot that the objects came from, and keep the objects of a mirrored commit unchanged. [Credentials](../../concepts/models/base-models.md#credentials) covers how the agent authenticates to OCI.

The annotations don't make a TensorRT-LLM mirror share: a model with `modelFormat.name: tensorrtllm` [doesn't share](#how-sharing-works), and downloads [the objects for its node's GPU](model-agent.md#tensorrt-llm-models) into its own `path`.

Changing only `downloadPolicy` doesn't make the nodes process an existing `oci://` model again. Set the policy and the annotations when you create the model, or [move the model](#move-an-existing-model-onto-the-shared-copy) to a new `path` in the same edit.

## Troubleshooting

### A model has a copy of its own

The `readlink` command from [Step 2](#step-2-check-the-shared-copy-on-the-node) prints nothing for a model's `path`, and `kubectl exec` reports `command terminated with exit code 1`. The model has a copy of its own on that node. The usual causes:

- The `path` already held files when you set `ReuseIfExists`.
- The model's `path`, or another shared model's `path`, is outside the models root.
- An OCI mirror's annotations are missing or invalid, or its object path doesn't end with them.
- The node couldn't resolve the revision to a commit, for example because Hugging Face was unreachable. The [agent's log](model-agent.md#troubleshooting) has `Cannot resolve HF revision for`, with the model and the error.
- The model is a [TensorRT-LLM model](model-agent.md#tensorrt-llm-models), with `modelFormat.name: tensorrtllm`. It [doesn't share](#how-sharing-works), whatever its `downloadPolicy`.

Fix the cause, then [move the model](#move-an-existing-model-onto-the-shared-copy) to a new `path`: the files already in its `path` stay its own. A TensorRT-LLM model is the exception: its copy is how it works, and a new `path` gets another copy, so leave it.

### A model is `Failed` on a node

The model's label on the node is `Failed`, and the agent's log has `task failed with error:` followed by one of these messages:

| Message | Cause |
| --- | --- |
| `child path <path> is outside cluster model root <root>` | A ClusterBaseModel's `path` is outside the models root. |
| `invalid shared Hugging Face artifact child path` | The `path` is relative, or has `..` in it. |
| `direct HF child path cannot be inside the shared artifact directory`, or `overlaps the shared artifact directory` for an OCI mirror | A directory in `path` is named `_artifacts`. |
| `shared Hugging Face artifact child path is required` | An OCI mirror has no `path`. |
| `retry budget exhausted` | The model waited more than 30 minutes for the shared copy, for example while another model downloaded it or while Hugging Face was unreachable. |
| `failed content validation` | The files downloaded for an `hf://` model don't match the commit's list of files. |
| `shared Hugging Face parent <key> has unrecorded child symlinks; refusing to replace files` | The copy has damaged files, but links that aren't in [the node's records](#losing-the-nodes-records) still point to it, usually because the records were lost. The agent leaves the files and every link in place. |
| `cannot replace child path <path> still used by another model` | You changed the model's source, commit or policy, and another model has the same `path`. Give this model its own `path`. |
| `cannot repair Shared bytes used by another model` | A repair during a [restore](#restoring-an-evicted-model) found the copy's files damaged, but another model's `path` or recorded files overlap the copy, or a link outside [the node's records](#losing-the-nodes-records) points to it. The agent replaces no file and keeps every link. |
| `Shared restoration cannot adopt a resident Direct path` | You [restored an evicted](#restoring-an-evicted-model) `hf://` model, and files that aren't the link to the shared copy sit at its `path`. The agent doesn't adopt them. Remove them, or move the model to a new `path`. |
| `legacy HF artifact has descendants` | Other models on the node link to its files through v1.2.2's `ReuseIfExists`. Restart the agent pod once they have copies of their own, or give this model a new `path`. |

The agent doesn't try a failed model again by itself. After you fix the cause, restart the agent pod on the node: see [A model stays `Updating`](model-agent.md#a-model-stays-updating).

## Clean up

Delete the two models:

```bash
kubectl delete -f models.yaml
```

```output
clusterbasemodel.ome.io "qwen2-5-7b-instruct" deleted
basemodel.ome.io "qwen2-5-7b-instruct" deleted from llama-demo namespace
```

The command returns once the agent on every node has removed both models: see [Delete a model](../../concepts/models/base-models.md#deleting-a-model). Check that the shared copy is gone from the node:

```bash
kubectl exec -n ome ome-model-agent-daemonset-4xkqz -- ls /mnt/data/models/_artifacts/Qwen/Qwen2.5-7B-Instruct
```

The command prints nothing: the agent deleted the copy's directory, and left the empty directories above it.

## Next steps

- [Run the model agent](model-agent.md): the agent's settings, and how it downloads and checks models.
- [Base models](../../concepts/models/base-models.md): how a model chooses its nodes, and what happens when you delete it.
- [Keep downloaded model files](configure-model-artifact-retention.md): keep a model's files on the nodes after you delete it.
