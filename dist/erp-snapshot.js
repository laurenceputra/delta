// Dated expressway rates verified against LTA publications and gantry map.
// Restorations from LTA’s 7 September 2026 PCU table, by gantry and SGT band.
export const SEPTEMBER_RESTORATIONS = {
  '35': [[420, 425, 100], [425, 445, 200], [445, 450, 200], [450, 455, 200], [455, 475, 200], [475, 480, 200], [480, 485, 250]],
  '36': [[535, 540, 150], [540, 545, 100], [545, 565, 100], [565, 570, 50]],
  '42': [[450, 455, 100], [455, 475, 200], [475, 480, 200], [480, 485, 300], [485, 505, 400], [505, 510, 400], [510, 515, 450], [515, 535, 500], [535, 540, 450], [540, 545, 400], [545, 565, 400], [565, 570, 350], [570, 575, 300], [575, 595, 300], [595, 600, 150]],
  '50': [[420, 425, 50], [425, 445, 100], [445, 450, 100], [450, 455, 250], [455, 475, 400], [475, 480, 400], [480, 485, 450], [485, 505, 500], [505, 510, 500], [510, 515, 550], [515, 535, 600], [535, 540, 400], [540, 545, 200], [545, 565, 200], [565, 570, 150], [570, 575, 100], [575, 595, 100], [595, 600, 50]],
  '51': [[1075, 1080, 100], [1080, 1085, 100], [1085, 1105, 100], [1105, 1110, 100], [1110, 1115, 100], [1115, 1135, 100], [1135, 1140, 50]],
  '65': [[450, 455, 50], [455, 475, 100], [475, 480, 100], [480, 485, 100]],
  '68': [[450, 455, 100], [455, 475, 200], [475, 480, 200], [480, 485, 250]],
  '52,53,74': [[450, 455, 300], [455, 475, 500], [475, 480, 350], [510, 515, 300], [515, 535, 400], [535, 540, 350], [540, 545, 300], [545, 565, 300], [565, 570, 250], [570, 575, 200], [575, 595, 200], [595, 600, 100]],
  '31,33,34': [[450, 455, 100], [455, 475, 200], [475, 480, 200], [480, 485, 300], [485, 505, 400], [505, 510, 400], [510, 515, 450], [515, 535, 500], [535, 540, 450], [540, 545, 400], [545, 565, 400], [565, 570, 350], [570, 575, 300], [575, 595, 300], [595, 600, 150]],
  '46,67': [[1075, 1080, 400], [1080, 1085, 400], [1085, 1105, 400], [1105, 1110, 400], [1110, 1115, 400], [1115, 1135, 400], [1135, 1140, 350], [1140, 1145, 300], [1145, 1165, 300], [1165, 1170, 200], [1170, 1175, 100], [1175, 1195, 100], [1195, 1200, 50]],
  '92,93': [[1110, 1115, 50], [1115, 1135, 100], [1135, 1140, 50]],
  '32,45': [[420, 425, 50], [425, 445, 100], [445, 450, 100], [450, 455, 150], [455, 475, 200], [475, 480, 200], [480, 485, 200]],
  '37,38': [[475, 480, 200], [480, 485, 200], [485, 505, 200], [505, 510, 150], [535, 540, 100], [540, 545, 100], [545, 565, 100], [565, 570, 50]],
};

function withTariffChanges(weekday, changes) {
  const revision = {...weekday};
  for (const [key, changed] of Object.entries(changes)) {
    const byStart = new Map(weekday[key].map(band => [band[0], band]));
    for (const band of changed) byStart.set(band[0], band);
    revision[key] = [...byStart.values()].sort((left, right) => left[0] - right[0]);
  }
  return revision;
}

export const LIVE_ERP_ENABLED = true;
export const ERP_SNAPSHOT = {
  reviewStatus: 'approved',
  from: '2026-11-23',
  through: '2027-12-31',
  // Date for reviewing the bundled rates again, independent of calendar coverage.
  reviewFrom: '2027-03-01',
  holidays: ['2026-12-25', '2027-01-01', '2027-02-06', '2027-02-07', '2027-02-08',
    '2027-03-10', '2027-03-26', '2027-05-01', '2027-05-17', '2027-05-20',
    '2027-08-09', '2027-10-28', '2027-12-25'],
  shortEves: ['2026-12-24', '2026-12-31', '2027-02-05', '2027-03-09', '2027-10-27', '2027-12-24', '2027-12-31'],
  // LTA pins projected to reviewed directed carriageways or one-way ramp links.
  gantries: [
    { id: 35, location: 'CTE before Braddell Rd', rateKey: '35', roadId: 'osm-way-477026785', direction: 'S', atM: 121.54,
      coordinate: [103.85946872, 1.34627746], ltaCoordinate: [103.859544595156, 1.34630898728722] },
    { id: 46, location: 'CTE after PIE', rateKey: '46,67', roadId: 'osm-way-638061573', direction: 'N', atM: 108.94,
      coordinate: [103.86214866, 1.33403679], ltaCoordinate: [103.862158627957, 1.33403731711135] },
    { id: 31, location: 'CTE after Braddell Rd', rateKey: '31,33,34', roadId: 'osm-way-482108838', direction: 'S', atM: 17.02,
      coordinate: [103.86230342, 1.33429673], ltaCoordinate: [103.862319900553, 1.33429776029387] },
    { id: 51, location: 'CTE before PIE exit', rateKey: '51', roadId: 'osm-way-652553047', direction: 'E', atM: 58.41,
      coordinate: [103.86061574, 1.32613708], ltaCoordinate: [103.860595050264, 1.3261603219109] },
    {id: 30, location: 'ECP toward city', rateKey: "30", roadId: "osm-way-477796388", ref: "ECP", direction: "W", atM: 156.29, coordinate: [103.87669528, 1.29536585], ltaCoordinate: [103.8767, 1.29527]},
    {id: 32, location: 'PIE at Woodsville Flyover', rateKey: "32,45", roadId: "osm-way-733564709", ref: "PIE", direction: "N", atM: 37.44, coordinate: [103.87052467, 1.32632086], ltaCoordinate: [103.870532957615, 1.32632947958352]},
    {id: 33, location: 'Serangoon Rd onto CTE', rateKey: "31,33,34", roadId: "osm-way-34123653", ref: "CTE", direction: null, atM: 52.72, coordinate: [103.864572, 1.32908655], ltaCoordinate: [103.864570397885, 1.32910418687177], ramp: true},
    {id: 34, location: 'Balestier Rd onto CTE', rateKey: "31,33,34", roadId: "osm-way-627321123", ref: "CTE", direction: null, atM: 35.4, coordinate: [103.85211108, 1.31845595], ltaCoordinate: [103.85211100924, 1.31845461108959], ramp: true},
    {id: 36, location: 'AYE before Alexandra Rd', rateKey: "36", roadId: "osm-way-75007297", ref: "AYE", direction: "E", atM: 136.97, coordinate: [103.79573383, 1.2874159], ltaCoordinate: [103.795725547986, 1.28740121634148]},
    {id: 37, location: 'PIE after Adam Rd exit', rateKey: "37,38", roadId: "osm-way-159090941", ref: "PIE", direction: "E", atM: 27.98, coordinate: [103.8200736, 1.33060454], ltaCoordinate: [103.820069683038, 1.33059597770337]},
    {id: 38, location: 'Whitley Rd onto PIE', rateKey: "37,38", roadId: "osm-way-229161767", ref: "PIE", direction: null, atM: 163.64, coordinate: [103.82917677, 1.32729234], ltaCoordinate: [103.829176882637, 1.32729264502703], ramp: true},
    {id: 41, location: 'AYE after North Buona Vista', rateKey: "41", roadId: "osm-way-788356174", ref: "AYE", direction: "W", atM: 125.93, coordinate: [103.77648092, 1.3012215], ltaCoordinate: [103.77648, 1.30122]},
    {id: 42, location: 'PIE onto CTE', rateKey: "42", roadId: "osm-way-546214983", ref: "PIE", direction: null, atM: 130.07, coordinate: [103.86457706, 1.3290139], ltaCoordinate: [103.86457345379, 1.32897426417223], ramp: true},
    {id: 50, location: 'KPE after Defu Flyover', rateKey: "50", roadId: "osm-way-627328481", ref: "KPE", direction: "S", atM: 2.57, coordinate: [103.90341457, 1.35954816], ltaCoordinate: [103.90342026314386, 1.359544930873536]},
    {id: 52, location: 'Clementi Ave 6 onto AYE', rateKey: "52,53,74", roadId: "osm-way-44628825", ref: "AYE", direction: null, atM: 112.8, coordinate: [103.76085768, 1.31513915], ltaCoordinate: [103.76085, 1.31514], ramp: true},
    {id: 53, location: 'Clementi Ave 2 onto AYE', rateKey: "52,53,74", roadId: "osm-way-44628840", ref: "AYE", direction: null, atM: 123.07, coordinate: [103.76639945, 1.30882479], ltaCoordinate: [103.76641, 1.30882], ramp: true},
    {id: 54, location: 'BKE after Dairy Farm Rd', rateKey: "54", roadId: "osm-way-641554700", ref: "BKE", direction: "E", atM: 46.84, coordinate: [103.78560046, 1.35499998], ltaCoordinate: [103.785584072373, 1.35497619417284]},
    {id: 65, location: 'PIE before Eunos Link', rateKey: "65", roadId: "osm-way-649592722", ref: "PIE", direction: "W", atM: 57.46, coordinate: [103.91245516, 1.3289604], ltaCoordinate: [103.912442043008, 1.32898761576127]},
    {id: 67, location: 'PIE onto CTE before Braddell', rateKey: "46,67", roadId: "osm-way-479176453", ref: "PIE", direction: null, atM: 396.79, coordinate: [103.86199893, 1.33379335], ltaCoordinate: [103.862011304094, 1.33379255155127], ramp: true},
    {id: 68, location: 'CTE slip to PIE / Serangoon', rateKey: "68", roadId: "osm-way-482108840", ref: "CTE", direction: null, atM: 16.66, coordinate: [103.86243516, 1.33430028], ltaCoordinate: [103.862410215902, 1.33429942187613], ramp: true},
    {id: 74, location: 'AYE after Jurong Town Hall', rateKey: "52,53,74", roadId: "osm-way-479116010", ref: "AYE", direction: "S", atM: 74.56, coordinate: [103.75876116, 1.31634869], ltaCoordinate: [103.75874, 1.31633]},
    {id: 80, location: 'KPE exit to citybound ECP', rateKey: "80", roadId: "osm-way-244833526", ref: "KPE", direction: null, atM: 212.28, coordinate: [103.87522169, 1.29379851], ltaCoordinate: [103.875221773091, 1.29379824000824], ramp: true},
    {id: 90, location: 'MCE exit to Marina Coastal Dr', rateKey: "90,91", roadId: "osm-way-244916055", ref: "MCE", direction: null, atM: 55.06, coordinate: [103.86731078, 1.27515125], ltaCoordinate: [103.86738655113764, 1.2750400109219449], ramp: true},
    {id: 91, location: 'MCE before Maxwell Rd exit', rateKey: "90,91", roadId: "osm-way-649594112", ref: "MCE", direction: "W", atM: 141.22, coordinate: [103.85555461, 1.2713433], ltaCoordinate: [103.85555839574523, 1.2713490987813139]},
    {id: 92, location: 'Marina Blvd onto MCE', rateKey: "92,93", roadId: "osm-way-265150888", ref: "MCE", direction: null, atM: 118.74, coordinate: [103.86597781, 1.27489244], ltaCoordinate: [103.86588748754765, 1.2749698542983376], ramp: true},
    {id: 93, location: 'MCE before Central Blvd exit', rateKey: "92,93", roadId: "osm-way-627327941", ref: "MCE", direction: "E", atM: 109.35, coordinate: [103.85561974, 1.27158341], ltaCoordinate: [103.85559594099307, 1.2715461314821868]},
  ],
  unmatched: [45, 73],
  // Only priced cells, checked by coordinate against DataMall and OneMotoring.
  weekday: {
    '36': [[480, 485, 50], [485, 505, 100], [505, 510, 100], [510, 515, 150], [515, 535, 200], [535, 540, 100]],
    '52,53,74': [[420, 425, 50], [425, 445, 100], [445, 450, 100], [450, 455, 250], [455, 475, 400], [475, 480, 300], [480, 485, 200], [485, 505, 200], [505, 510, 200], [510, 515, 250], [515, 535, 300], [535, 540, 250], [540, 545, 200], [545, 565, 200], [565, 570, 150], [570, 575, 100], [575, 595, 100], [595, 600, 50], [1050, 1055, 150], [1055, 1075, 300], [1075, 1080, 200], [1080, 1085, 100], [1085, 1105, 100], [1105, 1110, 50]],
    '41': [[1020, 1025, 50], [1025, 1045, 100], [1045, 1050, 100], [1050, 1055, 200], [1055, 1075, 300], [1075, 1080, 250], [1080, 1085, 200], [1085, 1105, 200], [1105, 1110, 200], [1110, 1115, 250], [1115, 1135, 300], [1135, 1140, 200], [1140, 1145, 100], [1145, 1165, 100], [1165, 1170, 50]],
    '54': [],
    '31,33,34': [[450, 455, 50], [455, 475, 100], [475, 480, 100], [480, 485, 200], [485, 505, 300], [505, 510, 300], [510, 515, 350], [515, 535, 400], [535, 540, 350], [540, 545, 300], [545, 565, 300], [565, 570, 250], [570, 575, 200], [575, 595, 200], [595, 600, 100]],
    '68': [[450, 455, 50], [455, 475, 100], [475, 480, 100], [480, 485, 200], [485, 505, 300], [505, 510, 300], [510, 515, 400], [515, 535, 500], [535, 540, 450], [540, 545, 400], [545, 565, 400], [565, 570, 350], [570, 575, 300], [575, 595, 300], [595, 600, 150]],
    '35': [[420, 425, 50], [425, 445, 100], [445, 450, 100], [450, 455, 100], [455, 475, 100], [475, 480, 100], [480, 485, 200], [485, 505, 300], [505, 510, 300], [510, 515, 300], [515, 535, 300], [535, 540, 300], [540, 545, 300], [545, 565, 300], [565, 570, 200], [570, 575, 100], [575, 595, 100], [595, 600, 50]],
    '46,67': [[1050, 1055, 200], [1055, 1075, 400], [1075, 1080, 350], [1080, 1085, 300], [1085, 1105, 300], [1105, 1110, 300], [1110, 1115, 300], [1115, 1135, 300], [1135, 1140, 250], [1140, 1145, 200], [1145, 1165, 200], [1165, 1170, 100]],
    '51': [[1050, 1055, 50], [1055, 1075, 100], [1075, 1080, 50]],
    '30': [],
    '73': [],
    '80': [],
    '50': [[450, 455, 150], [455, 475, 300], [475, 480, 300], [480, 485, 350], [485, 505, 400], [505, 510, 400], [510, 515, 450], [515, 535, 500], [535, 540, 300], [540, 545, 100], [545, 565, 100], [565, 570, 50]],
    '90,91': [],
    '92,93': [],
    '32,45': [[450, 455, 50], [455, 475, 100], [475, 480, 100], [480, 485, 150], [485, 505, 200], [505, 510, 200], [510, 515, 300], [515, 535, 400], [535, 540, 300], [540, 545, 200], [545, 565, 200], [565, 570, 150], [570, 575, 100], [575, 595, 100], [595, 600, 50]],
    '37,38': [[450, 455, 100], [455, 475, 200], [475, 480, 150], [480, 485, 100], [485, 505, 100], [505, 510, 100], [510, 515, 100], [515, 535, 100], [535, 540, 50]],
    '42': [[450, 455, 50], [455, 475, 100], [475, 480, 100], [480, 485, 200], [485, 505, 300], [505, 510, 300], [510, 515, 350], [515, 535, 400], [535, 540, 350], [540, 545, 300], [545, 565, 300], [565, 570, 250], [570, 575, 200], [575, 595, 200], [595, 600, 100]],
    '65': [[480, 485, 50], [485, 505, 100], [505, 510, 100], [510, 515, 150], [515, 535, 200], [535, 540, 150], [540, 545, 100], [545, 565, 100], [565, 570, 50]],
  },
};

// LTA’s 16 November 2026 notice restores September rates on 4 January with
// two changes. The half-hour notice leaves the five-minute edges unconfirmed.
ERP_SNAPSHOT.weekdayRevisions = [{
  from: '2027-01-04',
  weekday: withTariffChanges(withTariffChanges(ERP_SNAPSHOT.weekday, SEPTEMBER_RESTORATIONS), {
    '32,45': [[510, 515, null], [515, 535, 500], [535, 540, null]],
    '51': [[1020, 1025, null], [1025, 1045, 100], [1045, 1050, null], [1050, 1055, null]],
  }),
}];
