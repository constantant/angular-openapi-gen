import type { Pack } from './pack';
import { PackReceiver, PackSender, type PacksState } from './shell-messages';

const pack = (id: string, revision?: string): Pack => ({ pack: 1, id, name: id, situations: [], ...(revision ? { revision } : {}) });
const state = (packs: Pack[]): PacksState => ({ origin: 'https://x.test', packs, setup: { active: [] }, bases: {}, problems: [], demo: false });

describe('sending packs to a panel once per revision', () => {
  it('sends a pack whole once, then as a reference until its revision changes', () => {
    const sender = new PackSender();
    const receiver = new PackReceiver();
    const big = pack('big', 'r1');
    const first = receiver.receive(sender.send(state([big, pack('plain')])));
    expect(first?.packs.map((p) => p.id)).toEqual(['big', 'plain']);

    const sent = sender.send(state([big, pack('plain')]));
    expect(sent.packs[0]).toEqual({ id: 'big', revision: 'r1', same: true });
    expect(sent.packs[1]).toEqual(pack('plain')); // without a revision: always whole
    const second = receiver.receive(sent);
    expect(second?.packs[0]).toBe(first?.packs[0]); // the same object: what was worked out from it is kept

    const changed = sender.send(state([pack('big', 'r2')]));
    expect(changed.packs[0]).toEqual(pack('big', 'r2'));
    expect(receiver.receive(changed)?.packs[0].revision).toBe('r2');
  });

  it('cannot resolve a reference to a pack it never got', () => {
    expect(new PackReceiver().receive({ ...state([]), packs: [{ id: 'big', revision: 'r1', same: true }] })).toBeUndefined();
  });
});
