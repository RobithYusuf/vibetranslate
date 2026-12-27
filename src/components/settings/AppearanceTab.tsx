import { CheckCircle2, Circle, Monitor, Moon, Sun } from 'lucide-react';
import { useI18n } from '@/i18n';
import { readPlace, savePlace } from '@/services/popupPlace';
import SkinPicker, { PopupSkinRow } from '@/skins/SkinPicker';
import { useAppStore } from '@/stores/appStore';
import { FONT_OPTIONS } from '@/utils/constants';
import { isMac } from '@/utils/helpers';
import Select from '../Select';
import Toggle from '../Toggle';
import LookPicker from './LookPicker';
import MascotCard from './MascotCard';
import TextSize from './TextSize';
import { useThemePref, type ThemePref } from './theme';
import { btnGhost, Group, Row, Section, Segmented } from './ui';

/** Settings › Appearance: the theme, the mascot, and what the popups look like. */
export default function AppearanceTab({ notchAvailable, lookAgain }: {
  /** A display with a camera housing is connected. */
  notchAvailable: boolean;
  /** The place of the popup is kept outside of the store: have it read again. */
  lookAgain: () => void;
}) {
  const { t } = useI18n();
  const { uiFont, setUiFont, uiScale, setUiScale, voicePopupPosition, setVoicePopupPosition, prefs, setPref } = useAppStore();
  const [themePref, setThemePref] = useThemePref();
  const mac = isMac();
  const positions = [
    { value: 'top', label: t('positionTop') },
    { value: 'center', label: t('positionCenter') },
    { value: 'bottom', label: t('positionBottom') },
    // Kept visible while selected even with no notch connected (lid closed): a saved choice
    // must not vanish from the control that shows it.
    ...(notchAvailable || voicePopupPosition === 'notch' ? [{ value: 'notch', label: t('positionNotch') }] : []),
  ];

  const big = prefs.popupSize !== 'compact';
  // How much of the tiny screens below it covers.
  const [notchPart, popupPart] = prefs.popupSize === 'big' ? ['w-[62%] h-[30%]', 'w-[62%] h-[28%]'] : prefs.popupSize === 'medium' ? ['w-[55%] h-[21%]', 'w-[52%] h-[20%]'] : ['w-[48%] h-[11%]', 'w-[42%] h-[12%]'];
  const tinyWave = (place: string) => (
    <span className={`absolute flex items-center justify-between ${place}`}>
      {[30, 55, 90, 60, 35, 70, 100, 65, 40, 80, 50, 25, 60, 85, 45, 30].map((tall, i) => (
        <i key={i} className="w-px rounded-full bg-white" style={{ height: `${tall}%` }} />
      ))}
    </span>
  );

  return (
    <div className="space-y-6">
      <Group>
        <Row
          title={t('theme')}
          desc={t('themeDesc')}
          aside={
            <Segmented<ThemePref>
              className="w-[300px]"
              value={themePref}
              onChange={setThemePref}
              options={[
                { value: 'system', label: t('themeSystem'), icon: <Monitor size={13} /> },
                { value: 'light', label: t('themeLight'), icon: <Sun size={13} /> },
                { value: 'dark', label: t('themeDark'), icon: <Moon size={13} /> },
              ]}
            />
          }
        />
        <SkinPicker />
        <Row
          title={t('font')}
          aside={
            <Select
              value={uiFont}
              onChange={setUiFont}
              options={FONT_OPTIONS.map((f) => ({ value: f.id, label: f.id === 'system' ? t('fontSystem') : f.name }))}
              className="w-[220px]"
            />
          }
        />
        <TextSize value={uiScale} onChange={setUiScale} />
      </Group>

      <MascotCard />

      <Section
        title={t('sectionVoicePopup')}
        footnote={voicePopupPosition !== 'notch' ? undefined
          : big ? t(mac ? 'positionNotchHintBig' : 'positionNotchHintBigWin')
          : t(mac ? 'positionNotchHint' : 'positionNotchHintWin')}
      >
        <Group>
          <Row
            title={t('voicePopupSize')}
            desc={t('voicePopupSizeDesc')}
            aside={
              <Segmented
                className="w-[270px]"
                value={prefs.popupSize}
                onChange={(v) => setPref('popupSize', v)}
                options={[{ value: 'compact', label: t('sizeCompact') }, { value: 'medium', label: t('sizeMedium') }, { value: 'big', label: t('sizeBig') }]}
              />
            }
          />
          {big && (
            <Row
              title={t('voicePopupMovable')}
              desc={t(!prefs.voicePopupMovable ? 'voicePopupMovableDesc' : voicePopupPosition === 'notch' ? 'voicePopupMovableNotch' : 'voicePopupMovableOn')}
              aside={<>
                {prefs.voicePopupMovable && readPlace() && (
                  <button type="button" onClick={() => { savePlace(null); lookAgain(); }} className={btnGhost}>{t('voicePopupPutBack')}</button>
                )}
                <Toggle enabled={prefs.voicePopupMovable} onChange={(v) => setPref('voicePopupMovable', v)} label={t('voicePopupMovable')} />
              </>}
            />
          )}
          <PopupSkinRow />
          <LookPicker value={prefs.popupLook} onChange={(v) => setPref('popupLook', v)} />
          {prefs.popupLook !== 'wave' && (
            <Row
              title={t('loadingLook')}
              desc={t('loadingLookDesc')}
              aside={
                <Segmented
                  className="w-[270px]"
                  value={prefs.loadingRides ? 'same' : 'plain'}
                  onChange={(v) => setPref('loadingRides', v === 'same')}
                  options={[{ value: 'plain', label: t('lookWave') }, { value: 'same', label: t('loadingLookSame') }]}
                />
              }
            />
          )}
          <div className="p-2.5 grid gap-2" role="radiogroup" aria-label={t('voicePopupPosition')} style={{ gridTemplateColumns: `repeat(${positions.length}, minmax(0, 1fr))` }}>
            {positions.map((p) => {
              const on = voicePopupPosition === p.value;
              const notch = p.value === 'notch';
              return (
                <button
                  key={p.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => { setVoicePopupPosition(p.value); savePlace(null); lookAgain(); }}
                  className={`vt-press rounded-[9px] border p-1.5 text-left ${
                    on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-field hover:border-ink-3/60'
                  }`}
                >
                  {/* A tiny screen showing where the pill appears. */}
                  <div className="relative aspect-[2] rounded-[5px] overflow-hidden bg-gradient-to-b from-[rgb(var(--c-desk-a))] to-[rgb(var(--c-desk-b))]">
                    {(notch || mac) && (
                      <div className={`absolute left-1/2 top-0 -translate-x-1/2 bg-black rounded-b-[4px] ${notch ? notchPart : 'w-[25%] h-[6%]'}`}>
                        {notch && (big ? tinyWave('inset-x-[8%] bottom-[14%] h-[50%]') : <span className="absolute left-[12%] top-1/2 -translate-y-1/2 w-1 h-1 rounded-full bg-rec" />)}
                      </div>
                    )}
                    {!notch && (
                      <div
                        className={`absolute left-1/2 -translate-x-1/2 bg-[#1c1c1e]/90 ${popupPart} ${big ? 'rounded-[4px]' : 'rounded-full flex items-center pl-[6%]'} ${
                          p.value === 'top' ? 'top-[11%]' : p.value === 'center' ? 'top-1/2 -translate-y-1/2' : 'bottom-[9%]'
                        }`}
                      >
                        {big ? tinyWave('inset-x-[8%] inset-y-[18%]') : <span className="w-1 h-1 rounded-full bg-rec" />}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-center gap-1.5 pt-1.5 text-[12.5px] text-ink">
                    {on ? <CheckCircle2 size={14} className="text-accent" /> : <Circle size={14} className="text-line-strong" />}
                    <span className={on ? 'font-medium' : ''}>{p.label}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </Group>
      </Section>

    </div>
  );
}
