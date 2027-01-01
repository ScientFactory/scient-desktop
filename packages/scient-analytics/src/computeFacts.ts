/**
 * Closed Compute facts the contract applies itself, so no caller can widen them: where a runtime
 * came from, its language version, and public package names. A raw origin label can name a conda
 * environment or a folder, and a module name can be a lab's own code, so anything outside these
 * lists is dropped, never truncated or hashed.
 */

/** Who installed a runtime, as a category; never the environment's own name. */
export const COMPUTE_RUNTIME_ORIGINS = [
  "venv",
  "conda",
  "pixi",
  "poetry",
  "pipenv",
  "virtualenv",
  "uv",
  "pyenv",
  "asdf",
  "mise",
  "homebrew",
  "python-org",
  "microsoft-store",
  "python-launcher",
  "cran",
  "juliaup",
  "nix",
  "apple",
  "system",
  "jupyter-kernel",
  "none",
  "other",
] as const;
export type ComputeRuntimeOrigin = (typeof COMPUTE_RUNTIME_ORIGINS)[number];

const ORIGIN_NAMES: Readonly<Record<string, ComputeRuntimeOrigin>> = {
  conda: "conda",
  ".conda": "conda",
  pixi: "pixi",
  poetry: "poetry",
  pipenv: "pipenv",
  virtualenv: "virtualenv",
  uv: "uv",
  pyenv: "pyenv",
  asdf: "asdf",
  mise: "mise",
  homebrew: "homebrew",
  "python.org": "python-org",
  "microsoft store": "microsoft-store",
  "python launcher": "python-launcher",
  cran: "cran",
  juliaup: "juliaup",
  nix: "nix",
  "apple developer tools": "apple",
  system: "system",
  kernel: "jupyter-kernel",
  ".venv": "venv",
};

/**
 * The category of a runtime's discovery label (`conda: analysis`, `pixi: default`, `.venv`,
 * `venv/`, `Kernel: lab`, `Homebrew`); its own name after the colon is never kept.
 */
export function analyticsRuntimeOrigin(label: unknown): ComputeRuntimeOrigin {
  if (label === undefined || label === null || label === "") return "none";
  if (typeof label !== "string") return "other";
  const lower = label.trim().toLowerCase();
  const head = lower.split(":")[0]!.trim();
  if (Object.hasOwn(ORIGIN_NAMES, head)) return ORIGIN_NAMES[head]!;
  // A project's own virtual environment folder, such as `venv/` or `env/`.
  if (lower.endsWith("/") && !lower.includes(":")) return "venv";
  return "other";
}

/** A language version as major.minor (`3.12`), or undefined when it is not a plain version. */
export function analyticsRuntimeVersion(version: unknown): string | undefined {
  if (typeof version !== "string") return undefined;
  const match = /^v?(\d{1,2})\.(\d{1,3})(?:[.\-+a-z0-9]*)$/iu.exec(version.trim());
  return match === null ? undefined : `${match[1]}.${match[2]}`;
}

/**
 * Public Python packages whose names may be reported: Scient's own Toolkits and widely used
 * scientific packages. Import names map to the package a person installs (`sklearn` is
 * `scikit-learn`). A name outside this list, such as a lab's own module, is never sent.
 */
const PACKAGE_IMPORTS: Readonly<Record<string, string>> = {
  // Scient Toolkits
  numpy: "numpy",
  pandas: "pandas",
  scipy: "scipy",
  matplotlib: "matplotlib",
  nbformat: "nbformat",
  plotly: "plotly",
  seaborn: "seaborn",
  statsmodels: "statsmodels",
  sympy: "sympy",
  sklearn: "scikit-learn",
  openpyxl: "openpyxl",
  yaml: "pyyaml",
  PIL: "pillow",
  requests: "requests",
  pypdf: "pypdf",
  tabulate: "tabulate",
  jinja2: "jinja2",
  defusedxml: "defusedxml",
  xarray: "xarray",
  pyarrow: "pyarrow",
  h5py: "h5py",
  h5netcdf: "h5netcdf",
  zarr: "zarr",
  dask: "dask",
  cftime: "cftime",
  skimage: "scikit-image",
  tifffile: "tifffile",
  imageio: "imageio",
  imagecodecs: "imagecodecs",
  Bio: "biopython",
  pyfaidx: "pyfaidx",
  // Widely used scientific and data packages
  polars: "polars",
  duckdb: "duckdb",
  sqlalchemy: "sqlalchemy",
  networkx: "networkx",
  numba: "numba",
  joblib: "joblib",
  tqdm: "tqdm",
  patsy: "patsy",
  linearmodels: "linearmodels",
  pingouin: "pingouin",
  lifelines: "lifelines",
  pymc: "pymc",
  arviz: "arviz",
  xgboost: "xgboost",
  lightgbm: "lightgbm",
  catboost: "catboost",
  torch: "torch",
  torchvision: "torchvision",
  tensorflow: "tensorflow",
  keras: "keras",
  jax: "jax",
  transformers: "transformers",
  datasets: "datasets",
  sentence_transformers: "sentence-transformers",
  nltk: "nltk",
  spacy: "spacy",
  gensim: "gensim",
  umap: "umap-learn",
  cv2: "opencv-python",
  scanpy: "scanpy",
  anndata: "anndata",
  nibabel: "nibabel",
  mne: "mne",
  astropy: "astropy",
  geopandas: "geopandas",
  shapely: "shapely",
  rasterio: "rasterio",
  netCDF4: "netcdf4",
  pyreadstat: "pyreadstat",
  pyreadr: "pyreadr",
  xlrd: "xlrd",
  docx: "python-docx",
  pptx: "python-pptx",
  fitz: "pymupdf",
  pymupdf: "pymupdf",
  bs4: "beautifulsoup4",
  lxml: "lxml",
  bokeh: "bokeh",
  altair: "altair",
  ipywidgets: "ipywidgets",
  rpy2: "rpy2",
  rdkit: "rdkit",
  pysam: "pysam",
  prophet: "prophet",
  ipykernel: "ipykernel",
};

const LISTED_PACKAGES: ReadonlySet<string> = new Set(Object.values(PACKAGE_IMPORTS));

/** PEP 503's normal form: lower case, runs of `-`, `_` and `.` as one `-`. */
function normalizedDistribution(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/gu, "-");
}

const bareName = (name: unknown) =>
  typeof name === "string" ? /^\s*([A-Za-z0-9][A-Za-z0-9._-]{0,99})/u.exec(name)?.[1] : undefined;

/**
 * The listed package an install request names, or undefined. A requirement's version or extras
 * (`pandas>=2`, `dask[array]`) are dropped. An import name is a different package on the index
 * (`docx` is not `python-docx`), so it is not mapped.
 */
export function analyticsRequirementName(requirement: unknown): string | undefined {
  const bare = bareName(requirement);
  if (bare === undefined) return undefined;
  const distribution = normalizedDistribution(bare);
  return LISTED_PACKAGES.has(distribution) ? distribution : undefined;
}

/** The listed package that provides an imported module, or that the name already is. */
export function analyticsPackageName(name: unknown): string | undefined {
  const bare = bareName(name);
  if (bare === undefined) return undefined;
  // Import names are case-sensitive (`PIL`, `Bio`); the top-level module of `a.b` is `a`.
  const module = bare.split(".")[0]!;
  return Object.hasOwn(PACKAGE_IMPORTS, module)
    ? PACKAGE_IMPORTS[module]
    : analyticsRequirementName(bare);
}

/** The module a Python `ModuleNotFoundError` names in its fixed message, before any listing. */
export function missingPythonModule(message: unknown): string | undefined {
  if (typeof message !== "string") return undefined;
  return /^No module named '([A-Za-z_][A-Za-z0-9_.]{0,99})'/u.exec(message.trim())?.[1];
}
