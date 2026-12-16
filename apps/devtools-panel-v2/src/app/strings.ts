// Every text the panels show, in one place, so they can be translated later. Plain words: testers, POs and support
// staff read the side panel, so "situation", "mocked" and "real" — not rule, match or passthrough.
export const S = {
  appName: 'API Mocks',

  lookingUp: 'Looking at this tab…',
  noAccessTitle: 'Open API Mocks from this tab',
  noAccessText:
    'Click the API Mocks icon in the toolbar while this tab is in front, and this panel will follow it.',
  cannotRunTitle: 'API Mocks can’t run here',
  cannotRunText:
    'It works on web pages (http and https), not on browser or extension pages.',

  offTitle: 'Mock this site’s API',
  offText: (site: string) =>
    `Allow API Mocks on ${site} to switch the app into situations such as an empty list, an error or a slow ` +
    'server, without changing the app or its server. Your browser will ask you first.',
  allow: 'Allow on this site',
  turnOff: 'Turn off on this site',
  notAllowed: (pattern: string) => `The browser did not allow ${pattern}.`,
  reloadHint: 'Reload the page to start mocking it.',

  mockedNow: (n: number) =>
    n === 1 ? 'Mocked: 1 situation' : `Mocked: ${n} situations`,
  nothingMocked: 'Nothing is mocked: the site uses its real API.',
  allOff: 'All off',
  allOffHint: 'Turn every situation off; requests go to the real API again',
  allOffDone: 'All situations are off.',

  packsEmptyTitle: 'Open a pack',
  packsEmptyText:
    'A pack is a file from your developers with the situations this app can be put in. Paste its link or choose the file. The API’s OpenAPI spec (JSON or YAML) works too: situations are made from it.',
  packLabel: 'Pack',
  addPack: 'Add a pack or spec',
  packUrl: 'Link to a pack or an OpenAPI spec',
  packUrlPlaceholder: 'https://…/api.pack.json or openapi.yaml',
  load: 'Load',
  chooseFile: 'Choose a file…',
  reading: 'Reading…',
  demoText:
    'No pack at hand? The demo pack mocks the Swagger Petstore API. Add it here and use “Try it out” on the Petstore page.',
  addDemo: 'Add the demo pack',
  demoSite: 'https://petstore3.swagger.io/',
  demoSiteLabel: 'Open the Petstore page',

  welcomeTitle: 'API Mocks is installed',
  welcomeLead:
    'Put the app you test into situations such as an empty list, an error or a slow server, without changing the app or its server.',
  welcomeStartTitle: 'Start in four steps',
  welcomeSteps: [
    {
      title: 'Pin the icon.',
      text: 'Click the puzzle piece in the toolbar and pin API Mocks, so it is one click away.',
    },
    {
      title: 'Open the app you test, then click the icon.',
      text: 'The API Mocks panel opens beside the page and follows that tab.',
    },
    {
      title: 'Allow it on the site.',
      text: 'Your browser asks once per site. API Mocks does nothing on sites you have not allowed.',
    },
    {
      title: 'Add a pack and switch situations on.',
      text: 'A pack comes from your developers as a link or a file; the API’s OpenAPI spec works too. A mark on the page shows while anything is mocked, and All off puts everything back.',
    },
  ] as const,
  welcomeDemoTitle: 'No app at hand? Try the demo',
  welcomeDemoText:
    'Open the Swagger Petstore page, click the icon, allow the site, then choose “Add the demo pack”. Switch on “Finds Pets by status: empty list” and use “Try it out” on GET /pet/findByStatus: the answer comes from API Mocks.',
  welcomeDevTitle: 'For developers',
  welcomeDevText:
    'Press F12 and open the API Mocks v2 tab: every request the page makes, rules, breakpoints, answers made from the spec, contract checks and export to Playwright or Vitest tests.',
  welcomeSafeTitle: 'What it does and does not do',
  welcomeSafe: [
    'It runs only on sites you allow, and only answers the requests of the packs you switch on. Everything else reaches the real server.',
    'Packs, settings and reports stay in this browser. Nothing is uploaded; a report is a file you save and share yourself.',
    'AI answers in the DevTools panel are off until you add your own key; then only the schema and your words are sent.',
  ] as const,
  cancel: 'Cancel',
  removePack: 'Remove pack',
  notJson: (from: string) =>
    `${from} is neither a pack nor an OpenAPI spec: it is not JSON or YAML.`,
  loadFailed: (url: string, status: number) =>
    `Could not load ${url} (HTTP ${status}).`,
  onOfTotal: (on: number, total: number) => `${on} of ${total} on`,
  otherPacksOn: (n: number) =>
    n === 1
      ? '1 more situation is on in another pack.'
      : `${n} more situations are on in other packs.`,

  apiLocation: 'Where the API is',
  apiFromPack: (environment: string) => `from the pack (${environment})`,
  apiByHand: 'set by you',
  apiUnknown:
    'Not known for this site yet: the situations of this pack can’t work until it is set.',
  change: 'Change',
  save: 'Save',
  usePacks: 'Use the pack’s',
  apiInputLabel: 'API address',
  apiPlaceholder: 'https://api.example.com/v1',
  suggestion: (base: string, operations: number) =>
    `Use ${base} (the page used it for ${operations === 1 ? '1 operation' : `${operations} operations`})`,

  searchLabel: 'Find a situation',
  searchPlaceholder: 'Find a situation…',
  noMatch: 'No situation matches.',
  groupOn: (group: string, on: number) =>
    on > 0 ? `${group} (${on} on)` : group,
  otherGroup: 'Other',
  situationOn: (title: string) => `${title} is on.`,
  situationOff: (title: string) => `${title} is off.`,

  demo: 'Demo mode',
  demoHint:
    'The “Mocked” sign on the page shrinks to a dot, for presentations. The count on the toolbar icon stays.',
  problems: 'Needs attention',

  // DevTools panel: developers' words (rule, real API, break) are fine here.
  loopback: (name: string) => `Loopback: ${name}`,
  connected: 'Connected to the page',
  notConnected: 'No page connected',
  waitingCount: (n: number) =>
    n === 1
      ? '1 request is waiting for you'
      : `${n} requests are waiting for you`,
  traffic: 'Traffic',
  rules: 'Rules',
  situations: 'Situations',
  close: 'Close',

  outcome: {
    pending: 'Pending',
    held: 'Waiting',
    mocked: 'Mocked',
    refused: 'Refused',
    real: 'Real',
    'network-error': 'No response',
    aborted: 'Aborted',
  },
  trafficFilter: 'Filter by method, URL or rule',
  trafficShow: 'Show',
  showAll: 'All',
  showFailed: 'Failed',
  clear: 'Clear',
  trafficEmpty: 'No requests yet. They show here as the page makes them.',
  trafficNoMatch: 'No request matches.',
  statusLabel: 'Status',
  delayLabel: 'Delay (ms)',
  bodyLabel: 'Body (JSON)',
  ruleLabel: 'Rule',
  noRule: 'No rule matched it',
  waitingForYou: 'Waiting for you: answer it',
  respond: 'Respond',
  fail: 'Fail',
  continueToServer: 'Continue to server',
  drop: 'Drop (network error)',
  mockThis: 'Mock this',
  mockThisHint: 'Answer this request like this from now on',
  break: 'Break',
  breakHint: 'Hold this request from now on, until you answer it',
  failHint: 'Answer this request with an error 500 from now on',
  failedFromPanel: 'Failed from the DevTools panel',
  requestLabel: 'Request',
  responseLabel: 'Response',
  noHeaders: 'No headers set by the app',
  bodyOmitted: 'The body is not shown: too large, or not JSON or text.',
  noResponseYet: 'No response yet.',
  notJsonValue: (error: string) => `That is not JSON: ${error}`,

  rulesCount: (n: number) => (n === 1 ? '1 rule' : `${n} rules`),
  rulesEmpty:
    'No rules. Mock a request from Traffic, turn a situation on, or add a breakpoint.',
  addBreakpoint: 'Add a breakpoint',
  methodLabel: 'Method',
  anyMethod: 'Any method',
  urlPatternLabel: 'URL pattern',
  urlPatternPlaceholder:
    'https://api.example.com/v1/orders/* (* one segment, ** any)',
  add: 'Add',
  badUrl: 'Type a full URL, such as https://api.example.com/v1/orders/*.',
  catching: 'Catching',
  heldCount: (n: number) => `${n} waiting`,
  fromApp: 'from the app',
  fromTool: 'from a pack or this panel',
  requests: (n: number) => (n === 1 ? '1 request' : `${n} requests`),
  networkError: 'Network error',
  timeout: 'Timeout',
  realApi: 'Real API',
  appDefault: 'App’s own',
  catchMode: 'Catch every request',
  removeRule: 'Remove rule',

  // Value editor (everyone): a form made from the schema, or JSON.
  editAs: 'Edit as',
  form: 'Form',
  json: 'JSON',
  fillFromSpec: 'Fill from the spec',
  fillSample: 'Example from spec',
  fillSampleHint:
    'Replace the answer with an example made from the spec: its own examples where it has them, every field filled.',
  fillRequired: 'Required only',
  fillRequiredHint:
    'Replace the answer with only the fields the spec requires, each with a plain value.',
  noSchema: 'Form from the data',
  noSchemaHint: 'No spec for this answer: the form follows the data itself.',
  formatJson: 'Format',
  formatJsonHint: 'Indent the JSON',
  specProblems: (n: number) =>
    n === 1
      ? 'The spec does not allow this (1 problem):'
      : `The spec does not allow this (${n} problems):`,
  moreProblems: (n: string) => `and ${n} more`,
  formRoot: 'Answer',
  emptyValue: 'Empty (null)',
  removeField: (name: string) => `Remove ${name}`,
  addRow: '＋ Add a row',
  duplicateRow: 'Duplicate row',
  removeRow: 'Remove row',
  emptyList: 'No rows.',

  // Edge cases (developers' panel).
  edgeCases: 'Edge cases',
  edgeCasesHint:
    'Variants of this answer the screen should survive. One click answers with it.',
  noEdgeCases: 'Nothing to vary in this answer.',

  // State gallery (side panel).
  galleryTitle: 'Step through states',
  galleryText:
    'Show one part of the page in each of its states, one after the other, without reloading.',
  galleryEmpty: 'This pack has no states to step through.',
  galleryEndpoint: 'Part of the app',
  previousState: 'Previous state',
  nextState: 'Next state',
  stateOf: (n: number, total: number, title: string) =>
    `${n} of ${total}: ${title}`,
  statesCount: (n: number) => `${n} states: press › to start`,
  loadingState: 'Loading',
  editedState: 'edited',
  editState: 'Edit what it shows',
  showEdited: 'Show this',
  stopGallery: 'Stop',

  // Chaos (side panel).
  chaosTitle: 'Unreliable network',
  chaosText:
    'Some requests fail or slow down at random, as on a bad connection.',
  chaosOff: 'Off',
  chaosLight: 'A little',
  chaosHeavy: 'A lot',
  chaosRun: (seed: number) => `Run ${seed}`,
  chaosNewRun: 'New run',
  chaosNewRunHint:
    'Other requests fail. The same run number repeats the same failures.',
  chaosFate: (kind: string, delayMs?: number) =>
    kind === 'latency'
      ? `Chaos: slowed down ${delayMs ?? 0} ms`
      : kind === 'failure'
        ? 'Chaos: failed with 503'
        : kind === 'timeout'
          ? 'Chaos: never answered'
          : 'Chaos: no response',

  // Report (side panel): testers → developers.
  report: 'Report what you see',
  reportHint:
    'Save a file that recreates this page’s state for a developer: what is mocked, every request and its answer.',
  reportTitle: 'What went wrong?',
  reportTitlePlaceholder: 'A short title',
  reportNote: 'Details (optional)',
  reportNotePlaceholder: 'What you did, what you expected, what happened',
  reportCollecting: 'Collecting…',
  reportContents: (requests: number, errors: number, situations: number) =>
    `${requests === 1 ? '1 request' : `${requests} requests`}, ` +
    `${errors === 1 ? '1 page error' : `${errors} page errors`}, ` +
    (situations === 1 ? '1 situation on' : `${situations} situations on`),
  reportRedacted: 'Taken out before saving',
  reportNothingRedacted:
    'Nothing looked like a password, token or personal data.',
  reportRedaction: (name: string, where: string, count: number) =>
    `${name} (${where})${count > 1 ? ` ×${count}` : ''}`,
  reportScreenshot: 'Include a screenshot',
  reportNoScreenshot:
    'No screenshot: open this panel from the toolbar icon on the page’s tab to add one.',
  reportScreenshotHint:
    'Check it: a screenshot is saved as it is, personal data included.',
  saveReplay: 'Save replay file',
  saveHar: 'HAR',
  saveSummary: 'Summary (Markdown)',
  reportSaved: (file: string) => `Saved ${file}.`,

  // Open a replay (side panel): developers, support.
  openReplay: 'Open a replay…',
  openReplayHint:
    'A replay file from a report, or a HAR file from a browser’s Network panel.',
  replayOpened: (title: string) => `Showing the replay “${title}”.`,
  goToReportedPage: 'Go to the reported page',
  notAReplay: (reason: string) => `This file cannot be opened: ${reason}`,

  // Export (developers' panel).
  exportTitle: 'Export',
  exportHint: 'Write what the page is answered with now as a test or a pack.',
  exportPlaywright: 'Playwright test',
  exportVitest: 'Component test (Vitest)',
  exportPack: 'Pack file',
  exportNothing: 'Nothing is mocked: there is nothing to export.',
  exportSkipped: (n: number) =>
    n === 1 ? '1 rule was left out:' : `${n} rules were left out:`,

  // Version 1.
  v1Migrated: (packs: number) =>
    `Your mocks and scenarios from version 1 were moved into ${packs === 1 ? '1 pack' : `${packs} packs`} (named “from v1”).`,
  v1MigratedSkipped: (keys: readonly string[]) =>
    `Left out, because version 1 did not know where they are: ${keys.join(', ')}.`,
  v1ScenarioEmpty: (keys: readonly string[]) =>
    `None of this scenario’s endpoints (${keys.join(', ') || 'none'}) is in a pack of this site. Add the pack of their API first.`,
  v1ScenarioSkipped: (keys: readonly string[]) =>
    `The scenario was added without ${keys.join(', ')}: no pack of this site has them.`,
  dismiss: 'Dismiss',

  // Contract (spec vs. what the API answers).
  staleSituations: (n: number) =>
    n === 1
      ? '1 situation does not match the API description any more.'
      : `${n} situations do not match the API description any more.`,
  staleHint: 'Developers can see why in the DevTools panel’s Contract tab.',
  andMore: (n: number) => `and ${n} more`,
  drift: 'Not as the spec says',
  driftHint: 'The real API answered something its spec does not describe.',
  driftChecked: (operationId: string, key: string) =>
    `Checked against ${operationId}, response ${key}.`,
  driftFits: 'Fits the spec.',
  bodyRoot: '(the body)',
  tabContract: 'Contract',
  contractTitle: 'What the real API answered, against its spec',
  contractEmpty:
    'No real answer could be checked yet: it needs an OpenAPI spec, or a pack with response schemas (generated with --emitPack), and a request to one of its operations.',
  contractOperation: (checked: number, drifted: number) =>
    `${checked} checked, ${drifted} not as the spec says`,
  packCheckTitle: 'Situations that do not fit their own pack’s schemas',
  packCheckEmpty: 'Every situation fits its pack’s schemas.',
  valueDoesNotFit: 'This answer does not fit the spec:',
  diffTitle: (situation: string, n: number) =>
    n === 0
      ? `Same shape as “${situation}”.`
      : `${n === 1 ? '1 difference' : `${n} differences`} from “${situation}”`,
  diffKind: {
    missing: 'is in the mock, not in the real answer',
    extra: 'is in the real answer, not in the mock',
    type: 'has another type in the real answer',
    value: 'has another value',
  } as Record<'missing' | 'extra' | 'type' | 'value', string>,

  // AI generation.
  aiTitle: 'Describe an answer (AI)',
  aiPrompt: 'For example: three sold-out pets with long names',
  aiGenerate: 'Generate',
  aiCancel: 'Stop',
  aiUseExample: 'Use the current answer as an example (it is sent too)',
  aiWorking: (attempt: number) =>
    attempt <= 1
      ? 'Writing an answer…'
      : `Fixing what did not fit the spec (try ${attempt})…`,
  aiStillWrong:
    'The answer is in the editor, but it still does not fit the spec here:',
  aiPrivacy:
    'Sent: the response schema and your words. Not sent: the page, its traffic or the current answer (unless ticked).',
  aiSettings: 'AI settings',
  aiProvider: 'Model',
  aiProviders: {
    anthropic: 'Claude (your Anthropic API key)',
    chrome: 'Chrome built-in (Gemini Nano, on this computer)',
    ollama: 'Ollama (on this computer)',
  },
  aiKey: 'Anthropic API key',
  aiModel: 'Model name',
  aiKeyHint:
    'The key is kept in this extension on this computer, and sent only to api.anthropic.com. Use one you can revoke.',
  aiOllamaUrl: 'Ollama address',
  aiOllamaHint:
    'Start Ollama with OLLAMA_ORIGINS="chrome-extension://*" so the extension may call it.',
  aiChrome: (state: string) =>
    !state
      ? 'Uses the model built into Chrome, when the browser has it.'
      : state === 'available'
        ? 'Ready.'
        : state === 'unsupported'
          ? 'This browser has no built-in Prompt API.'
          : `Chrome says: ${state}.`,

  // Import (developers' panel).
  fromSpec: 'From the spec',
  specFilterLabel: 'Find an operation',
  specFilterPlaceholder: 'Filter by method, path or name',
  specOperationsNone:
    'No operations yet: add the API’s OpenAPI spec or a pack in Situations.',
  specOperationsNoMatch: 'No operation matches.',
  noResponseSchema: 'no response schema',
  fromCurl: 'Add from cURL',
  curlLabel: 'cURL command',
  curlPlaceholder:
    'Paste a command, e.g. from “Copy as cURL” in the Network panel',
  curlAdd: 'Add rule',
} as const;
