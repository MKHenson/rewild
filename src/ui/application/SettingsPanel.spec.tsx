import 'rewild-ui/compiler/jsx';
import { QualitySettings } from 'rewild-renderer/lib/utils/QualitySettings';
import { QUALITY_ASPECTS } from 'rewild-renderer/lib/utils/RenderQuality';
import { Select, Slider, Switch, Tab } from 'rewild-ui';
import { flushMicrotasks } from 'rewild-ui/lib/test-utils';
import { SettingsPanel } from './SettingsPanel';
import {
  AUDIO_SETTINGS_KEY,
  DEFAULT_VOLUMES,
  VOLUME_SETTINGS,
} from 'rewild-audio';
import { audioSettings } from '../../core/audio/audio';

// No viewport is mounted, so getQualitySettings() falls back to a standalone
// QualitySettings — which reads and writes localStorage. That is what these
// tests seed and assert against, rather than mocking the accessor: it is the
// same path the main menu takes, where there is no renderer either.
const stored = () => new QualitySettings();

describe('SettingsPanel', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => document.body.replaceChildren());

  // Connected rather than just rendered: the Modal's own buttons only exist
  // once it has run its render, which connectedCallback is what triggers.
  function createPanel() {
    const onClose = jest.fn();
    const panel = (<SettingsPanel onClose={onClose} />) as SettingsPanel;
    document.body.appendChild(panel);
    return { panel, onClose };
  }

  /** The Display tab's tier selects, in render order: overall tier first, then one per aspect. */
  const selectsOf = (panel: SettingsPanel) =>
    Array.from(
      panel
        .shadow!.querySelector('x-tab')!
        .querySelectorAll(
          ':not(.render-scale):not(.upscaler) > x-field > x-select'
        )
    ) as Select[];

  const scaleSelectOf = (panel: SettingsPanel) =>
    panel.shadow!.querySelector('.render-scale x-select') as Select;

  /** Modal renders its own buttons into its shadow root, not the panel's. */
  const buttonLabelled = (panel: SettingsPanel, label: string) => {
    const modal = panel.shadow!.querySelector('x-modal') as HTMLElement & {
      shadow: ShadowRoot;
    };
    return Array.from(modal.shadow.querySelectorAll('x-button')).find(
      (button) => button.textContent?.trim() === label
    ) as HTMLElement;
  };

  async function change(select: Select, value: string) {
    select.props.onChange!(value);
    await flushMicrotasks();
  }

  it('renders a Display tab', () => {
    const { panel } = createPanel();

    const tab = panel.shadow!.querySelector('x-tab') as Tab;
    expect(tab.props.label).toBe('Display');
  });

  it('renders a select for the overall tier and one per aspect', () => {
    const { panel } = createPanel();

    // One per aspect, plus the overall tier. Derived, so adding an aspect does
    // not fail a test that has nothing to say about it.
    expect(selectsOf(panel).length).toBe(QUALITY_ASPECTS.length + 1);
  });

  it('seeds the draft from the stored settings', () => {
    stored().apply('medium', { clouds: 'low' });
    const { panel } = createPanel();

    const [overall, clouds, cloudShadows] = selectsOf(panel);
    expect(overall.props.value).toBe('medium');
    expect(clouds.props.value).toBe('low');
    expect(cloudShadows.props.value).toBe('medium');
  });

  it('shows the overall tier for aspects that are not pinned', () => {
    stored().level = 'low';
    const { panel } = createPanel();

    expect(selectsOf(panel).map((s) => s.props.value)).toEqual(
      new Array(QUALITY_ASPECTS.length + 1).fill('low')
    );
  });

  describe('editing', () => {
    it('does not touch the live settings until Apply', async () => {
      const { panel } = createPanel();

      await change(selectsOf(panel)[0], 'low');

      expect(stored().level).toBe('high');
    });

    it('commits the overall tier on Apply', async () => {
      const { panel } = createPanel();

      await change(selectsOf(panel)[0], 'low');
      buttonLabelled(panel, 'Apply').click();

      expect(stored().level).toBe('low');
    });

    it('commits a per-aspect change on Apply', async () => {
      const { panel } = createPanel();

      await change(selectsOf(panel)[1], 'low');
      buttonLabelled(panel, 'Apply').click();

      expect(stored().aspect('clouds')).toBe('low');
      expect(stored().aspect('bloom')).toBe('high');
    });

    // The overall tier is the coarse control — it has to be able to undo
    // per-aspect tinkering the user can no longer see from that dropdown.
    it('resets every sub-section when the overall tier changes', async () => {
      const { panel } = createPanel();

      await change(selectsOf(panel)[1], 'low');
      await change(selectsOf(panel)[0], 'ultra');

      expect(selectsOf(panel).map((s) => s.props.value)).toEqual(
        new Array(QUALITY_ASPECTS.length + 1).fill('ultra')
      );
    });

    it('drops a pin set back to the overall tier', async () => {
      const { panel } = createPanel();

      await change(selectsOf(panel)[1], 'low');
      await change(selectsOf(panel)[1], 'high');
      buttonLabelled(panel, 'Apply').click();

      expect(stored().overrides).toEqual({});
    });
  });

  describe('render scale', () => {
    it('starts at 75%', () => {
      const { panel } = createPanel();

      expect(scaleSelectOf(panel).props.value).toBe('0.75');
    });

    it('commits the scale on Apply', async () => {
      const { panel } = createPanel();

      await change(scaleSelectOf(panel), '0.5');
      expect(stored().renderScale).toBe(0.75);
      buttonLabelled(panel, 'Apply').click();

      expect(stored().renderScale).toBe(0.5);
    });

    it('keeps the scale when the overall tier changes', async () => {
      stored().renderScale = 0.5;
      const { panel } = createPanel();

      await change(selectsOf(panel)[0], 'ultra');
      buttonLabelled(panel, 'Apply').click();

      expect(stored().renderScale).toBe(0.5);
    });
  });

  describe('upscaler', () => {
    const upscalerSelectOf = (panel: SettingsPanel) =>
      panel.shadow!.querySelector('.upscaler x-select') as Select;

    it('starts at the temporal upscaler', () => {
      const { panel } = createPanel();

      expect(upscalerSelectOf(panel).props.value).toBe('taau');
    });

    it('commits the upscaler on Apply', async () => {
      const { panel } = createPanel();

      await change(upscalerSelectOf(panel), 'off');
      expect(stored().upscaler).toBe('taau');
      buttonLabelled(panel, 'Apply').click();

      expect(stored().upscaler).toBe('off');
    });
  });

  describe('closing', () => {
    it('reports Cancel to the owner without applying', async () => {
      const { panel, onClose } = createPanel();

      await change(selectsOf(panel)[0], 'low');
      buttonLabelled(panel, 'Cancel').click();

      expect(onClose).toHaveBeenCalled();
      expect(stored().level).toBe('high');
    });

    it('reports Apply to the owner too, so the dialog closes', () => {
      const { panel, onClose } = createPanel();

      buttonLabelled(panel, 'Apply').click();

      expect(onClose).toHaveBeenCalled();
    });

    // The owner drops this component when onClose fires, so the draft goes with
    // it — the next visit seeds from the stored settings rather than from
    // whatever was abandoned last time.
    it('leaves no draft behind for the next visit', async () => {
      const { panel } = createPanel();
      await change(selectsOf(panel)[0], 'low');
      buttonLabelled(panel, 'Cancel').click();
      panel.remove();

      const { panel: reopened } = createPanel();

      expect(selectsOf(reopened)[0].props.value).toBe('high');
    });

    it('picks up a change made elsewhere since the last visit', () => {
      stored().level = 'ultra';

      const { panel } = createPanel();

      expect(selectsOf(panel)[0].props.value).toBe('ultra');
    });
  });

  describe('Audio tab', () => {
    afterEach(() => {
      for (const setting of VOLUME_SETTINGS)
        audioSettings.setVolume(setting, DEFAULT_VOLUMES[setting]);
      audioSettings.muteInBackground = true;
    });

    const slidersOf = (panel: SettingsPanel) =>
      Array.from(panel.shadow!.querySelectorAll('x-slider')) as Slider[];

    const storedAudio = () =>
      JSON.parse(localStorage.getItem(AUDIO_SETTINGS_KEY)!);

    it('renders an Audio tab after Display', () => {
      const { panel } = createPanel();

      const tabs = Array.from(panel.shadow!.querySelectorAll('x-tab')) as Tab[];
      expect(tabs.map((tab) => tab.props.label)).toEqual([
        'Display',
        'Audio',
        'Interface',
      ]);
    });

    it('renders a slider per volume, at the current setting', () => {
      audioSettings.setVolume('music', 0.35);

      const { panel } = createPanel();

      const sliders = slidersOf(panel);
      expect(sliders.length).toBe(VOLUME_SETTINGS.length);
      expect(sliders[VOLUME_SETTINGS.indexOf('music')].props.value).toBe(35);
    });

    it('applies and stores a volume as the slider moves, without Apply', () => {
      const { panel } = createPanel();

      slidersOf(panel)[VOLUME_SETTINGS.indexOf('world')].props.onChange!(40);

      expect(audioSettings.volume('world')).toBe(0.4);
      expect(storedAudio().volumes.world).toBe(0.4);
    });

    it('toggles muting in the background', () => {
      const { panel } = createPanel();

      const toggle = panel.shadow!.querySelector('x-switch') as Switch;
      toggle.props.onClick!(new MouseEvent('click'));

      expect(audioSettings.muteInBackground).toBe(false);
      expect(storedAudio().muteInBackground).toBe(false);
    });
  });

  describe('Interface tab', () => {
    afterEach(() => delete document.documentElement.dataset.theme);

    const themeSelectOf = (panel: SettingsPanel) => {
      const tabs = Array.from(panel.shadow!.querySelectorAll('x-tab'));
      const tab = tabs.find((t) => (t as Tab).props.label === 'Interface')!;
      return tab.querySelector('x-select') as Select;
    };

    it('shows dark when no theme is stored', () => {
      const { panel } = createPanel();

      expect(themeSelectOf(panel).props.value).toBe('dark');
    });

    it('applies and stores a theme as it changes, without Apply', async () => {
      const { panel } = createPanel();

      await change(themeSelectOf(panel), 'light');

      expect(document.documentElement.dataset.theme).toBe('light');
      expect(localStorage.getItem('rewild.ui.theme')).toBe('light');
      expect(themeSelectOf(panel).props.value).toBe('light');
    });
  });
});
