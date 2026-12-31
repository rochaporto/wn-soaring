import type {
  InspectorViewId,
  InspectorViewRegistry,
  InspectorViewSpec,
  UpcomingViewSlot,
} from '../../contracts/inspector';

export const DEFAULT_UPCOMING_VIEW_SLOTS: readonly UpcomingViewSlot[] = Object.freeze([
  Object.freeze({
    id: 'ensemble-plumes',
    label: 'Ensemble Plumes',
    description: '11 / 21-member spaghetti spread for W*, PFD & Hcrit',
    targetIteration: 'Iter 2',
    disabled: true,
  }),
  Object.freeze({
    id: 'route-cross-section',
    label: 'Route Cross-Section',
    description: 'Preferred: Bottom dock · terrain + clouds along task route',
    targetIteration: 'Iter 3',
    disabled: true,
  }),
  Object.freeze({
    id: 'wind-hodograph',
    label: 'Wind Hodograph',
    description: 'Multi-level wind shear & mountain wave profile',
    targetIteration: 'Iter 3',
    disabled: true,
  }),
  Object.freeze({
    id: 'airspace-brief',
    label: 'Airspace Brief',
    description: 'Active gliding sectors, NOTAMs & FL caps',
    targetIteration: 'Iter 3',
    disabled: true,
  }),
]);

export function createInspectorViewRegistry(
  views: readonly InspectorViewSpec[],
  upcomingSlots: readonly UpcomingViewSlot[] = DEFAULT_UPCOMING_VIEW_SLOTS,
): InspectorViewRegistry {
  const byId = new Map<InspectorViewId, InspectorViewSpec>();
  for (const spec of views) {
    if (byId.has(spec.id)) {
      throw new RangeError(`Duplicate InspectorViewSpec id: "${spec.id}"`);
    }
    byId.set(spec.id, spec);
  }

  const frozenViews = Object.freeze([...views]);
  const frozenUpcoming = Object.freeze([...upcomingSlots]);

  return Object.freeze({
    views: frozenViews,
    upcomingSlots: frozenUpcoming,
    getView(id: InspectorViewId): InspectorViewSpec | undefined {
      return byId.get(id);
    },
  });
}
