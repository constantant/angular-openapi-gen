// The DevTools page: adds the panel to DevTools for every inspected tab. It is the panels app's DevTools surface,
// which follows the inspected tab itself.
chrome.devtools.panels.create('API Mocks v2', 'icons/icon32.png', 'app/app.html?surface=devtools');
