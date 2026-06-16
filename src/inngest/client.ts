import { Inngest, EventSchemas } from 'inngest';
import type { BookingRequestedEvent } from '../types.js';

type Events = {
  'booking/requested': {
    data: BookingRequestedEvent['data'];
  };
};

export const inngest = new Inngest({
  id: 'booking-service',
  schemas: new EventSchemas().fromRecord<Events>(),
});
