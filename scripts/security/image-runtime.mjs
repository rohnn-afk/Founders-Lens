import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

// With the containerd image store Docker may identify an image by an OCI
// index or manifest. Trivy identifies its config. Verify that chain in the
// exact scanned archive before running a probe by immutable local ID.
export function containsConfig(id, config, readBlob, depth = 0) {
  if (!/^sha256:[a-f0-9]{64}$/.test(id) || depth > 2) return false;
  if (id === config) return true;
  const input = readBlob(id.slice(7));
  if ('sha256:' + createHash('sha256').update(input).digest('hex') !== id) return false;
  const item = JSON.parse(input);
  if (item.config) return item.config.digest === config;
  const target = item.manifests?.filter(m => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64');
  return target?.length === 1 && containsConfig(target[0].digest, config, readBlob, depth + 1);
}

export function archiveReader(artifact) {
  return hash => execFileSync('tar', ['-xOf', 'release/' + artifact + '.tar', 'blobs/sha256/' + hash]);
}
