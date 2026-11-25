import { dirname, resolve } from 'node:path';

export function deploymentHoldPath(dataDirectory) {
  return resolve(dirname(dataDirectory), '.release-hold');
}
