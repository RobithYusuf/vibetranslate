import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import toast from 'react-hot-toast';
import { listen } from '@tauri-apps/api/event';
import { useI18n } from '@/i18n';
import Select from '@/components/Select';
import Toggle from '@/components/Toggle';
import { readLook, saveLook, type MascotLook, type MascotSize, type Often } from '@/mascot/look';
import { SKIN_NAMES } from '@/skins/SkinPicker';
import { SKINS } from '@/skins/skins';
import { isMac } from '@/utils/helpers';
import { Group, Row, Section, Segmented } from './ui';

interface State { supported: boolean; on: boolean; plainIcon: boolean }

/** Settings › Appearance: the bird that lives on the screen, and the one in the menu bar. */
export default function MascotCard() {
  const { t } = useI18n();
  const [state, setState] = useState<State | null>(null);
  const [look, setLook] = useState(readLook);
  useEffect(() => {
    const read = () => { void invoke<State>('mascot_state').then(setState).catch(() => {}); };
    read();
    // Also switched on and off in the menu of the tray.
    const un = listen('mascot-on', read);
    return () => { void un.then((f) => f()); };
  }, []);
  if (!state?.supported) return null;
  const change = (part: Partial<MascotLook>) => { const next = { ...readLook(), ...part }; setLook(next); saveLook(next); };

  return (
    <Section title={t('mascotTitle')}>
      <Group>
        <Row
          title={t('mascotShow')}
          desc={t('mascotShowDesc')}
          aside={<Toggle enabled={state.on} label={t('mascotShow')} onChange={(on) => { setState({ ...state, on }); toast.success(`${t('mascotShow')}: ${t(on ? 'noticeOn' : 'noticeOff')}\n${t('saved')}`, { id: 'saved', duration: 1900 }); void invoke('mascot_set', { on }).catch(() => {}); }} />}
        />
        {state.on && <>
          <Row
            title={t('mascotSize')}
            aside={<Segmented<MascotSize> className="w-[260px]" value={look.size} onChange={(size) => change({ size })} options={[{ value: 'small', label: t('sizeCompact') }, { value: 'medium', label: t('sizeMedium') }, { value: 'big', label: t('sizeBig') }]} />}
          />
          <Row
            title={t('mascotCostume')}
            aside={
              <Select
                value={look.costume}
                ariaLabel={t('mascotCostume')}
                onChange={(v) => change({ costume: v as MascotLook['costume'] })}
                options={[{ value: 'same', label: t('mascotSame') }, ...SKINS.map((s) => ({ value: s, label: t(SKIN_NAMES[s]) }))]}
                className="w-[180px]"
                maxHeight={330}
              />
            }
          />
          <Row
            title={t('mascotActs')}
            desc={t('mascotActsDesc')}
            aside={<Segmented<Often> className="w-[260px]" value={look.often} onChange={(often) => change({ often })} options={[{ value: 'often', label: t('mascotOften') }, { value: 'sometimes', label: t('mascotSometimes') }, { value: 'never', label: t('mascotNever') }]} />}
          />
          <Row title={t('mascotRests')} desc={t('mascotRestsDesc')} aside={<Toggle enabled={look.rests} label={t('mascotRests')} onChange={(rests) => change({ rests })} />} />
          <Row title={t('mascotQuick')} desc={t('mascotQuickDesc')} aside={<Toggle enabled={look.quick} label={t('mascotQuick')} onChange={(quick) => change({ quick })} />} />
        </>}
        {isMac() && (
          <Row
            title={t('mascotIcon')}
            aside={<Segmented className="w-[260px]" value={state.plainIcon ? 'plain' : 'bird'} onChange={(v) => { const plain = v === 'plain'; setState({ ...state, plainIcon: plain }); void invoke('mascot_plain_icon', { plain }).catch(() => {}); }} options={[{ value: 'bird', label: t('mascotIconBird') }, { value: 'plain', label: t('mascotIconPlain') }]} />}
          />
        )}
      </Group>
    </Section>
  );
}
