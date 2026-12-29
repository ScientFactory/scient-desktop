import { callsIn, type FormulaPart } from "./calls.ts";

/**
 * How many arguments Excel takes in each function, asked of Excel itself. "2-4": two to four. "2+2": two, or any
 * number of pairs more.
 */
const counts = {
  "0": "FALSE NA NOW PI RAND TODAY TRUE",
  "0-1": "COLUMN ROW SHEET SHEETS",
  "0-5": "RANDARRAY",
  "1":
    "ABS ACOS ACOSH ACOT ACOTH ARABIC AREAS ASC ASIN ASINH ATAN ATANH BAHTTEXT BIN2DEC CHAR CLEAN CODE " +
    "COLUMNS COS COSH COT COTH COUNTBLANK CSC CSCH DATEVALUE DAY DBCS DEGREES ERF.PRECISE ERFC " +
    "ERFC.PRECISE ERROR.TYPE EVEN EXP FACT FACTDOUBLE FISHER FISHERINV FORMULATEXT GAMMA GAMMALN " +
    "GAMMALN.PRECISE GAUSS HEX2DEC HOUR IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCSC " +
    "IMCSCH IMEXP IMLN IMLOG10 IMLOG2 IMREAL IMSEC IMSECH IMSIN IMSINH IMSQRT IMTAN INFO INT ISBLANK " +
    "ISERR ISERROR ISEVEN ISFORMULA ISLOGICAL ISNA ISNONTEXT ISNUMBER ISODD ISOWEEKNUM ISREF ISTEXT LEN " +
    "LENB LN LOG10 LOWER MDETERM MINUTE MINVERSE MONTH MUNIT N NORM.S.INV NORMSDIST NORMSINV NOT OCT2DEC " +
    "ODD PHI PROPER RADIANS ROWS SEC SECH SECOND SIGN SIN SINGLE SINH SQRT SQRTPI T TAN TANH TIMEVALUE " +
    "TRANSPOSE TRIM TYPE UNICHAR UNICODE UPPER VALUE YEAR",
  "1+1":
    "AND AVEDEV AVERAGE AVERAGEA CONCAT CONCATENATE COUNT COUNTA DEVSQ GCD GEOMEAN HARMEAN HSTACK " +
    "IMPRODUCT IMSUM KURT LCM MAX MAXA MEDIAN MIN MINA MODE MODE.MULT MODE.SNGL MULTINOMIAL OR PRODUCT " +
    "SKEW SKEW.P STDEV STDEV.P STDEV.S STDEVA STDEVP STDEVPA SUM SUMPRODUCT SUMSQ VAR VAR.P VAR.S VARA " +
    "VARP VARPA VSTACK XOR",
  "1-2":
    "ARRAYTOTEXT BIN2HEX BIN2OCT CEILING.PRECISE CELL DEC2BIN DEC2HEX DEC2OCT DELTA DOLLAR ERF " +
    "FLOOR.PRECISE GESTEP HEX2BIN HEX2OCT HYPERLINK INDIRECT IRR ISO.CEILING LEFT LEFTB LOG OCT2BIN " +
    "OCT2HEX RIGHT RIGHTB ROMAN TRUNC USDOLLAR VALUETOTEXT WEEKDAY WEEKNUM",
  "1-3": "CEILING.MATH FIXED FLOOR.MATH NUMBERVALUE TOCOL TOROW TRIMRANGE UNIQUE",
  "1-4": "GROWTH LINEST LOGEST SEQUENCE SORT TREND",
  "2":
    "ATAN2 BESSELI BESSELJ BESSELK BESSELY BITAND BITLSHIFT BITOR BITRSHIFT BITXOR CEILING CHIDIST " +
    "CHIINV CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHITEST COMBIN COMBINA CORREL COUNTIF COVAR " +
    "COVARIANCE.P COVARIANCE.S DAYS DECIMAL DOLLARDE DOLLARFR EDATE EFFECT EOMONTH EXACT F.TEST FLOOR " +
    "FREQUENCY FTEST FVSCHEDULE IFERROR IFNA IMDIV IMPOWER IMSUB INTERCEPT LARGE MMULT MOD MROUND " +
    "NOMINAL NORM.S.DIST PEARSON PERCENTILE PERCENTILE.EXC PERCENTILE.INC PERCENTOF PERMUT PERMUTATIONA " +
    "POWER QUARTILE QUARTILE.EXC QUARTILE.INC QUOTIENT RANDBETWEEN REPT ROUND ROUNDDOWN ROUNDUP RSQ " +
    "SLOPE SMALL STEYX SUMX2MY2 SUMX2PY2 SUMXMY2 T.DIST.2T T.DIST.RT T.INV T.INV.2T TEXT TINV TRIMMEAN",
  "2+1": "CHOOSE CHOOSECOLS CHOOSEROWS NPV SUBTOTAL",
  "2+2": "COUNTIFS IFS",
  "2-3":
    "AVERAGEIF BASE COMPLEX DAYS360 DROP FILTER FIND FINDB IF LOOKUP MATCH NETWORKDAYS PERCENTRANK " +
    "PERCENTRANK.EXC PERCENTRANK.INC RANK RANK.AVG RANK.EQ REGEXTEST SEARCH SEARCHB SUMIF TAKE WORKDAY " +
    "WRAPCOLS WRAPROWS XIRR YEARFRAC Z.TEST ZTEST",
  "2-4": "EXPAND FORECAST.ETS.SEASONALITY INDEX NETWORKDAYS.INTL REGEXEXTRACT WORKDAY.INTL XMATCH",
  "2-5": "ADDRESS",
  "2-6": "TEXTAFTER TEXTBEFORE TEXTSPLIT",
  "3":
    "BINOM.INV CHISQ.DIST CONFIDENCE CONFIDENCE.NORM CONFIDENCE.T CONVERT CRITBINOM DATE DATEDIF " +
    "DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP DSUM DVAR DVARP EXPON.DIST EXPONDIST " +
    "F.DIST.RT F.INV F.INV.RT FDIST FINV FORECAST FORECAST.LINEAR GAMMA.INV GAMMAINV LOGINV LOGNORM.INV " +
    "LOGNORMDIST MID MIDB MIRR NEGBINOMDIST NORM.INV NORMINV PDURATION POISSON POISSON.DIST RRI SLN " +
    "STANDARDIZE T.DIST TBILLEQ TBILLPRICE TBILLYIELD TDIST TIME XNPV",
  "3+1": "AGGREGATE SWITCH TEXTJOIN",
  "3+2": "AVERAGEIFS MAXIFS MINIFS SUMIFS",
  "3-4":
    "BINOM.DIST.RANGE COUPDAYBS COUPDAYS COUPDAYSNC COUPNCD COUPNUM COUPPCD HLOOKUP PROB SUBSTITUTE " +
    "VLOOKUP",
  "3-5": "BETA.INV BETADIST BETAINV FV NPER OFFSET PMT PV REGEXREPLACE",
  "3-6": "FORECAST.ETS FORECAST.ETS.STAT RATE XLOOKUP",
  "3-7": "FORECAST.ETS.CONFINT",
  "4":
    "BINOM.DIST BINOMDIST F.DIST GAMMA.DIST GAMMADIST HYPGEOMDIST ISPMT LOGNORM.DIST NEGBINOM.DIST " +
    "NORM.DIST NORMDIST REPLACE REPLACEB SERIESSUM SYD T.TEST TTEST WEIBULL WEIBULL.DIST",
  "4-5": "ACCRINTM DB DDB DISC INTRATE PRICEDISC RECEIVED YIELDDISC",
  "4-6": "BETA.DIST IPMT PPMT",
  "5": "HYPGEOM.DIST",
  "5-6": "DURATION MDURATION PRICEMAT YIELDMAT",
  "5-7": "VDB",
  "6": "CUMIPMT CUMPRINC",
  "6-7": "AMORDEGRC AMORLINC PRICE YIELD",
  "6-8": "ACCRINT",
  "7-8": "ODDLPRICE ODDLYIELD",
  "8-9": "ODDFPRICE ODDFYIELD",
};
const limits = new Map(
  Object.entries(counts).flatMap(([count, names]) => {
    const [least = 0, more] = count.split(/[-+]/).map(Number);
    const open = count.includes("+");
    const limit = { least, most: open ? 255 : (more ?? least), step: open ? (more ?? 1) : 1 };
    return names.split(" ").map((name) => [name, limit] as const);
  }),
);

/** The arguments that must be cells, by place. From the star on they repeat. */
const cells = new Map(
  Object.entries({
    r: "AREAS COLUMN COUNTBLANK COUNTIF FORMULATEXT ISFORMULA OFFSET ROW",
    ".r": "CELL RANK RANK.AVG RANK.EQ",
    "r.r": "AVERAGEIF SUMIF",
    "*r.": "COUNTIFS",
    "r*r.": "AVERAGEIFS MAXIFS MINIFS SUMIFS",
    ".*r": "SUBTOTAL",
    "....*r": "AGGREGATE",
    "r..": "DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP DSUM DVAR DVARP",
  }).flatMap(([places, names]) => names.split(" ").map((name) => [name, places] as const)),
);

function mustBeCells(name: string, index: number): boolean {
  const [first = "", repeated = ""] = cells.get(name)?.split("*") ?? [];
  const place =
    index < first.length ? first[index] : repeated[(index - first.length) % repeated.length];
  return place === "r";
}

/** Functions that can give cells and not only what is in them. */
const giveCells = new Set(
  "CHOOSE DROP IF IFS INDEX INDIRECT OFFSET REDUCE SWITCH TAKE TRIMRANGE XLOOKUP".split(" "),
);

function cannotBeCells({ text: whole, operator, calls }: FormulaPart): boolean {
  const text = whole.replace(/^[(\s]+(.*?)[)\s]+$/s, (_, inner: string) =>
    inner.includes("(") ? `${inner})` : inner,
  );
  if (operator || /^(?:"|\{|#(?!REF!)|(?:TRUE|FALSE)$)/i.test(text)) return true;
  if (text === "" || Number.isFinite(Number(text))) return true;
  const [call] = calls;
  // Only what the argument is as a whole counts. A name nobody knows here may stand for cells.
  return call?.text === text && limits.has(call.name) && !giveCells.has(call.name);
}

/** Why Excel would not take the formula. It calls a file with such a formula damaged. */
export function refusedByExcel(formula: string): string | undefined {
  for (const { name, args } of callsIn(formula)) {
    const limit = limits.get(name);
    if (!limit) continue;
    const { least, most, step } = limit;
    if (args.length < least || args.length > most || (args.length - least) % step !== 0)
      return `${name} has the wrong number of arguments`;
    if (args.some((arg, index) => mustBeCells(name, index) && cannotBeCells(arg)))
      return `${name} needs cells where it has a value`;
  }
  return undefined;
}
