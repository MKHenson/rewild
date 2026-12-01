import type { PlayerInput } from './PlayerInput';
import { MOVE_SPEED, PlayerWalk, WalkState } from './PlayerWalk';
import { Stamina } from './Stamina';

function input(keys: Partial<PlayerInput> = {}): PlayerInput {
  const held = {
    yaw: 0,
    movingForward: false,
    movingBackward: false,
    movingLeft: false,
    movingRight: false,
    padMoveX: 0,
    padMoveY: 0,
    sprintHeld: false,
    pushing: true,
    ...keys,
  };
  return held as unknown as PlayerInput;
}

function state(over: Partial<WalkState> = {}): WalkState {
  return {
    input: input(),
    stamina: new Stamina(),
    overweight: false,
    swimming: false,
    crouching: false,
    immersion: 0,
    wind: null,
    x: 0,
    z: 0,
    ...over,
  };
}

const DT = 1;
const DELTA = 0.5;

function walk(over: Partial<WalkState>): PlayerWalk {
  const w = new PlayerWalk();
  w.step(state(over), DT, DELTA);
  return w;
}

describe('PlayerWalk', () => {
  it('walks forward along -z at a yaw of 0', () => {
    const w = walk({ input: input({ movingForward: true }) });
    expect(w.moveX).toBeCloseTo(0);
    expect(w.moveZ).toBeCloseTo(-MOVE_SPEED);
  });

  it('steps right along +x at a yaw of 0', () => {
    const w = walk({ input: input({ movingRight: true }) });
    expect(w.moveX).toBeCloseTo(MOVE_SPEED);
    expect(w.moveZ).toBeCloseTo(0);
  });

  it('turns with the yaw', () => {
    const w = walk({
      input: input({ movingForward: true, yaw: Math.PI / 2 }),
    });
    expect(w.moveX).toBeCloseTo(-MOVE_SPEED);
    expect(w.moveZ).toBeCloseTo(0);
  });

  it('pushes at the stick tilt', () => {
    const w = walk({ input: input({ padMoveY: -0.5 }) });
    expect(w.moveZ).toBeCloseTo(-MOVE_SPEED * 0.5);
  });

  it('halves the pace when overweight, and does not sprint', () => {
    const w = walk({
      overweight: true,
      input: input({ movingForward: true, sprintHeld: true }),
    });
    expect(w.sprinting).toBe(false);
    expect(w.moveZ).toBeCloseTo(-MOVE_SPEED * 0.5);
  });

  it('halves the pace when crouching on land', () => {
    const w = walk({
      crouching: true,
      input: input({ movingForward: true }),
    });
    expect(w.moveZ).toBeCloseTo(-MOVE_SPEED * 0.5);
  });

  it('sprints faster than it walks', () => {
    const w = walk({ input: input({ movingForward: true, sprintHeld: true }) });
    expect(w.sprinting).toBe(true);
    expect(-w.moveZ).toBeGreaterThan(MOVE_SPEED);
  });
});
