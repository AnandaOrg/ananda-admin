'use client';

import { useTranslations } from 'next-intl';
import { useDelayed } from '@/lib/hooks';
import { Card, LoadingLive, PageHeader, Sk } from '@/components/ui';
import { SettingsTabs } from './settings-tabs';
import css from '../settings.module.css';

/** Bar widths that vary row to row, so the skeleton reads like real rows. */
const W = [0.9, 0.7, 0.82, 0.6, 0.86];

/**
 * Settings while it loads: the real title and tabs, then the page's own shape (business rules on the
 * start side, the settings cards with their label · value rows on the end side). No tiles or table,
 * since Settings has neither (QA 24 Nov).
 */
export function SettingsSkeleton({ delayed }: { delayed?: boolean }) {
  const t = useTranslations('admin');
  const late = useDelayed(true);
  if (delayed && !late) return null;
  return (
    <div className="page" aria-busy>
      <LoadingLive />
      <PageHeader crumbs={[{ label: t('settings.title') }]} kicker={<Sk w={140} h={12} />} title={t('settings.title')} />
      <SettingsTabs value="rules" onChange={() => {}} />
      <div className={`cols even ${css.grid}`} aria-hidden>
        <Card className={css.rulesCard} title={t('settings.rulesTitle')}>
          <Sk w="55%" h={12} />
          <div className={css.rules}>
            {W.map((k, i) => (
              <div key={i} className={css.rule}>
                <span className={css.ruleHead}>
                  <Sk w={`${Math.round(40 * k)}%`} h={14} />
                </span>
                <Sk w={`${Math.round(95 * k)}%`} h={10} />
                <Sk w={`${Math.round(70 * k)}%`} h={10} className="sk-gap" />
              </div>
            ))}
          </div>
        </Card>
        <div className={css.cards}>
          {[5, 5, 3].map((rows, c) => (
            <Card key={c} className={css.cfgCard} title={<Sk w={110} h={16} />}>
              <dl className={css.kv}>
                {W.slice(0, rows).map((k, i) => (
                  <div key={i} className={css.kvRow}>
                    <dt>
                      <Sk w={Math.round(140 * k)} h={12} />
                    </dt>
                    <dd>
                      <Sk w={Math.round(120 * k)} h={12} />
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
