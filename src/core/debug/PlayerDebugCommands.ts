import { painSound } from '../audio/VoiceSound';
import { WORLD_DAMAGE } from '../creatures/Health';
import { Player } from '../routing/player/Player';
import { STAMINA_FULL } from '../routing/player/Stamina';
import { OXYGEN_FULL } from '../routing/player/Oxygen';
import { BASE_CARRY, ItemStack } from '../inventory/Inventory';
import { ITEMS } from '../inventory/Items';

/** Reads and sets the player's stats in a running game. */
export function registerPlayerDebugCommands() {
  const player = (name: string): Player | null => {
    const p = Player.current;
    if (!p) console.log(`${name}() — no player in a game`);
    return p;
  };

  const number = (value: unknown, min: number, max: number): number | null =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : null;

  (window as any).player = () => {
    const p = player('player');
    if (!p) return;
    const body = p.bodyTemperature;
    console.log(
      `Player: health ${p.health.toFixed(1)}, hunger ${p.hunger.toFixed(
        1
      )}, stamina ${p.stamina.value.toFixed(1)}${
        p.stamina.exhausted ? ' (exhausted)' : ''
      }, oxygen ${p.oxygen.value.toFixed(
        1
      )}, body temperature ${body.value.toFixed(2)}${
        body.held ? ' (held)' : ''
      }, wet ${body.wet.toFixed(2)}`
    );
  };

  (window as any).setHealth = (value?: number) => {
    const p = player('setHealth');
    if (!p) return;
    const v = number(value, 0, 100);
    if (v === null) {
      console.log(`setHealth(0..100) — now ${p.health.toFixed(1)}`);
      return;
    }
    p.health = v;
    console.log(`Health → ${v}`);
  };

  (window as any).hurtPlayer = (amount: number = 10) => {
    const p = player('hurtPlayer');
    if (!p) return;
    p.damage(amount, WORLD_DAMAGE);
    console.log(
      `Hurt ${amount} → health ${p.health.toFixed(1)}, grunt ${
        painSound(amount) ?? 'none'
      }`
    );
  };

  (window as any).setHunger = (value?: number) => {
    const p = player('setHunger');
    if (!p) return;
    const v = number(value, 0, 100);
    if (v === null) {
      console.log(`setHunger(0..100) — now ${p.hunger.toFixed(1)}`);
      return;
    }
    p.hunger = v;
    console.log(`Hunger → ${v}`);
  };

  (window as any).godMode = (on?: boolean) => {
    const p = player('godMode');
    if (!p) return;
    p.godMode = typeof on === 'boolean' ? on : !p.godMode;
    console.log(
      p.godMode
        ? 'God mode on — hunger and oxygen hold, you fly where you look at 3x ' +
            'walking pace (Shift for faster), Space rises, C sinks. The panel ' +
            'top right shows where you are, sea biome included. ' +
            'godMode() again turns it off.'
        : 'God mode off.'
    );
  };

  (window as any).setStamina = (value?: number) => {
    const p = player('setStamina');
    if (!p) return;
    const v = number(value, 0, STAMINA_FULL);
    if (v === null) {
      console.log(
        `setStamina(0..${STAMINA_FULL}) — now ${p.stamina.value.toFixed(1)}`
      );
      return;
    }
    p.stamina.set(v);
    console.log(`Stamina → ${v}. It refills as normal from here.`);
  };

  (window as any).setOxygen = (value?: number) => {
    const p = player('setOxygen');
    if (!p) return;
    const v = number(value, 0, OXYGEN_FULL);
    if (v === null) {
      console.log(
        `setOxygen(0..${OXYGEN_FULL}) — now ${p.oxygen.value.toFixed(1)}`
      );
      return;
    }
    p.oxygen.value = v;
    console.log(`Oxygen → ${v}`);
  };

  (window as any).setBodyTemperature = (value?: number | 'weather') => {
    const p = player('setBodyTemperature');
    if (!p) return;
    const body = p.bodyTemperature;
    if (value === 'weather') {
      body.held = false;
      console.log('Body temperature follows the weather again');
      return;
    }
    const v = number(value, -1, 1);
    if (v === null) {
      console.log(
        `setBodyTemperature(-1..1) — 1 really hot, -1 really cold; held until setBodyTemperature('weather'). Now ${body.value.toFixed(
          2
        )}${body.held ? ' (held)' : ''}`
      );
      return;
    }
    body.value = v;
    body.held = true;
    console.log(
      `Body temperature held at ${v}. setBodyTemperature('weather') lets it go.`
    );
  };
  (window as any).inventory = () => {
    const p = player('inventory');
    if (!p) return;
    const inv = p.inventory;
    const show = (s: ItemStack | null, n: number) =>
      `${n}: ${s ? `${s.count} × ${s.id}` : '-'}`;
    const slots = inv.slots
      .slice(0, inv.packSize)
      .map((s, i) => show(s, i + 1));
    const quick = inv.slots.slice(inv.packSize).map((s, j) => show(s, j + 1));
    console.log(
      `${inv.pack.name}: ${slots.join(', ')}. Quick: ${quick.join(
        ', '
      )}. ${inv.weight.toFixed(1)} / ${inv.capacity} kg${
        inv.overweight ? ' (overweight)' : ''
      }`
    );
  };

  (window as any).giveItem = (id?: string, count = 1) => {
    const p = player('giveItem');
    if (!p) return;
    if (!id || !ITEMS.has(id)) {
      console.log(
        `giveItem(id, count) — one of: ${[...ITEMS.keys()].join(', ')}`
      );
      return;
    }
    const rest = p.inventory.add({ id, count: Math.max(1, Math.floor(count)) });
    if (rest && !p.dropStack(rest))
      console.log(`No room for ${rest.count} × ${id}`);
    else if (rest)
      console.log(`No room for ${rest.count} × ${id}, so it dropped`);
  };

  (window as any).setBaseCarry = (kg?: number) => {
    const p = player('setBaseCarry');
    if (!p) return;
    const v = number(kg, -1000, 1000);
    if (v === null) {
      console.log(
        `setBaseCarry(kg) — kilograms carried with no pack. Default ${BASE_CARRY}, now ${p.inventory.baseCarry}`
      );
      return;
    }
    p.inventory.baseCarry = v;
    p.inventory.onChange?.();
    console.log(`Base carry → ${v} kg, capacity ${p.inventory.capacity} kg`);
  };

  (window as any).resetInventory = () =>
    player('resetInventory')?.resetInventory();
}
