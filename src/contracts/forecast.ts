export type SoaringLayer = 'pfd' | 'wstar' | 'hcrit' | 'xc';
export type EnsembleStat = 'p10' | 'p50' | 'p90' | 'spread';
export type GliderPolar = 'club' | '15m' | '18m' | 'open';
export type DemoScenario = 'populated' | 'empty' | 'loading' | 'error' | 'rbac';
export type UnitSystem = 'metric' | 'aviation';
export type ThemeMode = 'light' | 'dark';
export type ModelId = 'icon-ch1' | 'icon-ch2';
export type DataMode = 'sample' | 'http';

export interface GeoBounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export interface Airfield {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly lat: number;
  readonly lng: number;
  readonly elev_m: number;
}

export interface LocalPin {
  readonly id: string;
  readonly label: string;
  readonly lat: number;
  readonly lng: number;
  readonly airfieldId?: string;
  readonly createdAt?: string;
}

export interface TerrainElevationGrid {
  readonly width: number;
  readonly height: number;
  readonly bounds: GeoBounds;
  readonly hsurf_m: Uint16Array;
}

export interface ModelCycleInfo {
  readonly init_time: string;
  readonly resolution_km: number;
  readonly members: number;
  readonly horizon_hours: number;
  readonly stale: boolean;
}

export interface CycleManifest {
  readonly schema_version: 1;
  readonly data_mode: DataMode;
  readonly updated_utc: string;
  readonly models: Readonly<Record<ModelId, ModelCycleInfo>>;
  readonly airfields: readonly Airfield[];
  readonly title: string;
  readonly source: string;
  readonly disclaimer: string;
}

export interface LayerGridRequest {
  readonly layer: SoaringLayer;
  readonly day: number;
  readonly hour: number;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly scenario?: DemoScenario;
}

export interface QuantizedLayerGrid {
  readonly layer: SoaringLayer;
  readonly stat: EnsembleStat;
  readonly model: ModelId;
  readonly day: number;
  readonly hour: number;
  readonly polar: GliderPolar;
  readonly width: number;
  readonly height: number;
  readonly bounds: GeoBounds;
  readonly values: Uint8Array;
  readonly hsurf_m?: Uint16Array;
  readonly maxValue: number;
}

export interface DomainPeaksRequest {
  readonly day: number;
  readonly hour: number;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly scenario?: DemoScenario;
}

export interface DomainPeaksSummary {
  readonly day: number;
  readonly hour: number;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly peaks: Readonly<Record<SoaringLayer, number>>;
  readonly pfdSpreadMaxKm: number;
  readonly hcritSpreadMaxM: number;
  readonly highSpread: boolean;
}

export interface PointAnalysisRequest {
  readonly lat: number;
  readonly lng: number;
  readonly day: number;
  readonly stat?: EnsembleStat;
  readonly polar?: GliderPolar;
  readonly scenario?: DemoScenario;
}

export interface EnsembleQuantiles {
  readonly p10: number;
  readonly p50: number;
  readonly p90: number;
}

export interface SkewTProfile {
  readonly hour: number;
  readonly p_hpa: readonly number[];
  readonly alt_m: readonly number[];
  readonly t_c: readonly number[];
  readonly td_c: readonly number[];
  readonly u_ms: readonly number[];
  readonly v_ms: readonly number[];
  readonly lcl_m: number;
  readonly zero_lvl_m: number;
  readonly hcrit_msl_m: number;
  readonly bl_wind_kt: number;
  readonly bl_wind_dir_deg: number;
}

export interface PointAnalysisResponse {
  readonly lat: number;
  readonly lng: number;
  readonly hsurf_m: number;
  readonly inside_domain: boolean;
  readonly model: ModelId;
  readonly day: number;
  readonly airfield?: Airfield;
  readonly attribution: string;
  readonly disclaimer: string;
  readonly hours: readonly number[];
  readonly pfd_by_polar: Readonly<Record<GliderPolar, EnsembleQuantiles>>;
  readonly wstar: readonly number[];
  readonly wstar_p10?: readonly number[];
  readonly wstar_p90?: readonly number[];
  readonly hcrit_msl: readonly number[];
  readonly hcrit_agl: readonly number[];
  readonly hcrit_p10_msl?: readonly number[];
  readonly hcrit_p90_msl?: readonly number[];
  readonly xc_by_polar: Readonly<Record<GliderPolar, readonly number[]>>;
  readonly skewt_by_hour: Readonly<Record<number, SkewTProfile>>;
}

export interface ForecastDataClient {
  readonly mode: DataMode;
  getLatestManifest(scenario?: DemoScenario): Promise<CycleManifest>;
  getTerrainGrid(): Promise<TerrainElevationGrid>;
  getLayerGrid(req: LayerGridRequest): Promise<QuantizedLayerGrid>;
  getPointAnalysis(req: PointAnalysisRequest): Promise<PointAnalysisResponse>;
  getDomainPeaks?(req: DomainPeaksRequest): Promise<DomainPeaksSummary>;
}
