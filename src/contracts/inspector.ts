import type { ReactNode } from 'react';
import type {
  EnsembleStat,
  GliderPolar,
  PointAnalysisResponse,
  ThemeMode,
  UnitSystem,
} from './forecast';

export type InspectorViewId = 'meteogram' | 'skewt' | 'split';
export type InspectorDockMode = 'side' | 'bottom';

export interface InspectorViewProps {
  readonly analysis: PointAnalysisResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly day: number;
  readonly hour: number;
  readonly polar: GliderPolar;
  readonly stat: EnsembleStat;
  readonly units: UnitSystem;
  readonly theme: ThemeMode;
  readonly dockMode: InspectorDockMode;
  readonly onSelectHour?: (hour: number) => void;
  readonly onRetry?: () => void;
}

export interface InspectorViewSpec {
  readonly id: InspectorViewId;
  readonly label: string;
  readonly description: string;
  readonly supportsHourScrub: boolean;
  readonly render: (props: InspectorViewProps) => ReactNode;
}

export interface UpcomingViewSlot {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly targetIteration: 'Iter 2' | 'Iter 3';
  readonly disabled: true;
}

export interface InspectorViewRegistry {
  readonly views: readonly InspectorViewSpec[];
  readonly upcomingSlots: readonly UpcomingViewSlot[];
  getView(id: InspectorViewId): InspectorViewSpec | undefined;
}
