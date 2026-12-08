import { PageHeader } from '../components/Layout';
import { EventsView } from '../components/EventsView';

export function EventsPage() {
  return (
    <>
      <PageHeader title="Events" />
      <EventsView />
    </>
  );
}
