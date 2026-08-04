import { hostname } from 'node:os';
import Bonjour from 'bonjour-service';

const SERVICE_TYPE = 'lymage';

export interface LanDiscoveryPublisher {
  close: () => Promise<void>;
}

export function publishLanService(port: number): LanDiscoveryPublisher {
  const bonjour = new Bonjour();
  bonjour.publish({
    name: `Lymage (${hostname()})`,
    type: SERVICE_TYPE,
    protocol: 'tcp',
    port,
    txt: {
      product: 'lymage',
      api: 'v1',
    },
  });

  return {
    close: () => new Promise((resolve) => bonjour.destroy(() => resolve())),
  };
}
