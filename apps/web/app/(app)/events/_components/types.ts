import type { Flavour } from '@ananda/shared';

export type EventStatus = 'upcoming' | 'on' | 'past';
export type EventKind = 'event' | 'festival';
/** Who sells at the event (Royi A13): brokers with commission, or ANANDA staff with none. */
export type EventSellers = 'brokers' | 'staff';

export interface EventItem {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
  place: string;
  kind: EventKind;
  sellers: EventSellers;
  status: EventStatus;
  brokers: { id: string; name: string }[];
  stockUnits: number;
  soldUnits: number;
  /** Taken at the event excl. VAT: recorded event sales plus linked orders. */
  salesCents: number;
  /** Only sent to users who can see Expenses. */
  expensesCents?: number;
}

export interface EventsList {
  tiles: { stockUnits: number; eventsWithStock: number; upcoming: number; salesThisYearCents: number; expensesThisYearCents?: number };
  items: EventItem[];
}

export interface EventDetail {
  event: { id: string; name: string; startsOn: string; endsOn: string; place: string; kind: EventKind; sellers: EventSellers; status: EventStatus; createdAt: string };
  brokers: { id: string; name: string }[];
  stock: { flavour: Flavour; units: number; cartons: number; movedUnits: number; soldUnits: number }[];
  totals: { stockUnits: number; soldUnits: number; movedUnits: number; salesCents: number };
  warehouseAvailableCartons: Record<Flavour, number> | null;
  /** Every broker on the event (onEvent), then anyone removed who already sold there. */
  sales: { brokerId: string; name: string; onEvent: boolean; invited: boolean; units: number; cartons: number; byFlavour: Record<Flavour, number>; commissionCents: number; salesCents: number }[];
  /** Add a broker (9 Dec 2026): active brokers not on the event yet. */
  addableBrokers: { id: string; name: string }[];
  /** Move stock: free cartons in each warehouse, main first (Admins only). */
  warehouses?: { id: string; name: string; isMain: boolean; availableCartons: Record<Flavour, number> }[];
  /** The broker viewing it has not answered their invitation yet. */
  myInvite?: 'pending' | null;
  movements: { id: string; flavour: Flavour; units: number; kind: 'event_out' | 'event_in' | 'event_sale'; createdAt: string; byName: string | null }[];
  expenses?: { id: string; spentOn: string; category: string; description: string; netCents: number; totalCents: number; paid: boolean }[];
  expensesCents?: number;
  canEdit: boolean;
}

export const STATUS_TONE: Record<EventStatus, 'info' | 'good' | 'mute'> = { upcoming: 'info', on: 'good', past: 'mute' };
