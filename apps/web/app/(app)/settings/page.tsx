'use client';

import { Suspense } from 'react';
import { SettingsSkeleton } from './_components/settings-skeleton';
import { SettingsView } from './_components/settings-view';

export default function SettingsPage() {
  return (
    <Suspense fallback={<SettingsSkeleton delayed />}>
      <SettingsView />
    </Suspense>
  );
}
