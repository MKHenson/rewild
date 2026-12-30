import { Dispatcher } from 'rewild-common';

export type PlayStoreEvents = { kind: 'changed' };

/** Whether the open level is running in the editor viewport. */
export class PlayStore {
  playing = false;

  readonly dispatcher = new Dispatcher<PlayStoreEvents>();

  start() {
    this.setPlaying(true);
  }

  stop() {
    this.setPlaying(false);
  }

  private setPlaying(value: boolean) {
    if (this.playing === value) return;
    this.playing = value;
    this.dispatcher.dispatch({ kind: 'changed' });
  }
}

export const playStore = new PlayStore();
