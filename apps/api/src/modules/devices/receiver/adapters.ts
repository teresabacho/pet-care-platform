import { ProtocolAdapter } from './adapter';
import { OsmandAdapter } from './osmand.adapter';
import { Tlt2hAdapter } from './tlt2h.adapter';

// Every protocol the receiver listens for. New device model = new adapter here.
export const RECEIVER_ADAPTERS: readonly ProtocolAdapter[] = [new Tlt2hAdapter(), new OsmandAdapter()];
