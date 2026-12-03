'use client';

import { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { SettingsSkeleton } from '../_components/settings-skeleton';
import { SettingsView } from '../_components/settings-view';

/** Deep links such as /settings/company and /settings/bank (Home onboarding) open that panel. */
export default function SettingsSectionPage() {
  const { section } = useParams<{ section: string }>();
  return (
    <Suspense fallback={<SettingsSkeleton delayed />}>
      <SettingsView initial={section} />
    </Suspense>
  );
}
