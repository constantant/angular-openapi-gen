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
    'A pack is a file from your developers with the situations this app can be put in. Paste its link or choose the file.',
  packLabel: 'Pack',
  addPack: 'Add a pack',
  packUrl: 'Link to a pack',
  packUrlPlaceholder: 'https://…/api.pack.json',
  load: 'Load',
  chooseFile: 'Choose a file…',
  cancel: 'Cancel',
  removePack: 'Remove pack',
  notJson: (from: string) => `${from} is not a JSON file.`,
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
} as const;
