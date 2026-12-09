import { PageHeader } from '../components/Layout';
import { EventsView } from '../components/EventsView';
import { t } from '../lib/i18n';

export function EventsPage() {
  return (
    <>
      <PageHeader title={t('Events')} />
      <EventsView />
    </>
  );
}
