import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Hand } from 'lucide-react';
import toast from 'react-hot-toast';
import { listen } from '@tauri-apps/api/event';
import { useI18n } from '@/i18n';
import Select from '@/components/Select';
import Toggle from '@/components/Toggle';
import { readLook, saveLook, type MascotLook, type MascotSize, type Often, type Panel } from '@/mascot/look';
import { SKIN_NAMES } from '@/skins/SkinPicker';
import { SKINS } from '@/skins/skins';
import { isMac } from '@/utils/helpers';
import { btnSecondary, Group, Picks, Row, Section, Segmented } from './ui';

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
          aside={<>
            {state.on && <button type="button" onClick={() => { void invoke('mascot_call').catch(() => {}); }} title={t('mascotCallDesc')} className={btnSecondary}><Hand size={13} />{t('mascotCall')}</button>}
            <Toggle enabled={state.on} label={t('mascotShow')} onChange={(on) => { setState({ ...state, on }); toast.success(`${t('mascotShow')}: ${t(on ? 'noticeOn' : 'noticeOff')}\n${t('saved')}`, { id: 'saved', duration: 1900 }); void invoke('mascot_set', { on }).catch(() => {}); }} />
          </>}
        />
        {state.on && <>
          <Row
            title={t('mascotLooks')}
            aside={<>
              <Segmented<MascotSize> className="w-[210px]" value={look.size} onChange={(size) => change({ size })} options={[{ value: 'small', label: t('sizeCompact') }, { value: 'medium', label: t('sizeMedium') }, { value: 'big', label: t('sizeBig') }]} />
              <Select
                value={look.costume}
                ariaLabel={t('mascotCostume')}
                onChange={(v) => change({ costume: v as MascotLook['costume'] })}
                options={[{ value: 'same', label: t('mascotSame') }, ...SKINS.map((s) => ({ value: s, label: t(SKIN_NAMES[s]) }))]}
                className="w-[170px]"
                maxHeight={330}
              />
            </>}
          />
          <Row
            title={t('mascotPanel')}
            aside={<Segmented<Panel> className="w-[270px]" value={look.panel} onChange={(panel) => change({ panel })} options={[{ value: 'black', label: t('mascotPanelBlack') }, { value: 'glass', label: t('mascotPanelGlass') }, { value: 'none', label: t('mascotPanelNone') }]} />}
          />
          <Row
            title={t('mascotActs')}
            desc={t('mascotActsDesc')}
            aside={<Segmented<Often> className="w-[210px]" value={look.often} onChange={(often) => change({ often })} options={[{ value: 'often', label: t('mascotOften') }, { value: 'sometimes', label: t('mascotSometimes') }, { value: 'never', label: t('mascotNever') }]} />}
          />
          <Row
            title={t('mascotHabits')}
            desc={t('mascotHabitsDesc')}
            aside={<Picks<'rests' | 'quick' | 'follows'>
              label={t('mascotHabits')}
              value={look}
              onChange={(key, on) => change({ [key]: on })}
              options={[{ value: 'rests', label: t('mascotRests'), title: t('mascotRestsDesc') }, { value: 'quick', label: t('mascotQuick'), title: t('mascotQuickDesc') }, { value: 'follows', label: t('mascotFollows'), title: t('mascotFollowsDesc') }]}
            />}
          />
        </>}
        {isMac() && (
          <Row
            title={t('mascotIcon')}
            aside={<Segmented className="w-[210px]" value={state.plainIcon ? 'plain' : 'bird'} onChange={(v) => { const plain = v === 'plain'; setState({ ...state, plainIcon: plain }); void invoke('mascot_plain_icon', { plain }).catch(() => {}); }} options={[{ value: 'bird', label: t('mascotIconBird') }, { value: 'plain', label: t('mascotIconPlain') }]} />}
          />
        )}
      </Group>
    </Section>
  );
}
