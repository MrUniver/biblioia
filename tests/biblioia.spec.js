const { test, expect } = require('@playwright/test');

const works = Array.from({ length: 10 }, (_, i) => ({
  id: `https://openalex.org/W${i + 1}`,
  display_name: `Publication ${i + 1}`,
  publication_year: 2020 + (i % 7),
  type: i % 2 ? 'article' : 'book',
  authorships: [{ author: { display_name: `Auteur ${i + 1}` } }],
  primary_location: { source: { display_name: 'Revue de test' }, landing_page_url: `https://example.org/${i + 1}` },
  open_access: { is_oa: i % 2 === 0 },
  abstract_inverted_index: { Étude: [0], numéro: [1], [String(i + 1)]: [2] },
}));

async function mockOpenAlex(page) {
  const calls = [];
  await page.route('https://api.openalex.org/works**', async route => {
    const url = new URL(route.request().url());
    calls.push(url);
    const isNext = url.searchParams.get('cursor') === 'cursor-page-2';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        meta: { count: 20, next_cursor: isNext ? null : 'cursor-page-2' },
        results: isNext ? works.map((work, i) => ({ ...work, id: `${work.id}-next`, display_name: `Publication suivante ${i + 1}` })) : works,
      }),
    });
  });
  return calls;
}

async function openSourcesWithSavedItems(page, items, libraries = []) {
  await page.evaluate(({ items, libraries }) => {
    localStorage.setItem('biblioia-saved', JSON.stringify(items));
    localStorage.setItem('biblioia-libraries', JSON.stringify(libraries));
  }, { items, libraries });
  await page.goto('/sources.html');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test('recherche, affiche les 10 premiers résultats et charge les 10 suivants', async ({ page }) => {
  const calls = await mockOpenAlex(page);
  await page.getByRole('searchbox').fill('climat et santé');
  await page.getByRole('button', { name: /rechercher/i }).click();
  await expect(page.locator('.result-card')).toHaveCount(10);
  await expect(page.locator('#loaded-count')).toContainText('10 publications chargées sur 20 trouvées');
  await expect(page.locator('#load-more')).toBeVisible();
  expect(calls[0].searchParams.get('search')).toBe('climat et santé');
  expect(calls[0].searchParams.get('per_page')).toBe('10');
  await page.locator('#load-more').click();
  await expect(page.locator('.result-card')).toHaveCount(20);
  await expect(page.locator('#loaded-count')).toContainText('20 publications chargées sur 20 trouvées');
  expect(calls).toHaveLength(2);
  expect(calls[1].searchParams.get('cursor')).toBe('cursor-page-2');
});

test('historique de recherche relance une requête et reste après rechargement', async ({ page }) => {
  const calls = await mockOpenAlex(page);
  await page.getByRole('searchbox').fill('climat et santé');
  await page.getByRole('button', { name: /rechercher/i }).click();
  await expect(page.locator('.result-card')).toHaveCount(10);
  await expect(page.locator('#search-history')).toBeVisible();
  await expect(page.locator('.history-query')).toHaveText(/climat et santé/);
  await page.reload();
  await mockOpenAlex(page);
  await page.locator('.history-query').click();
  await expect(page.locator('#query')).toHaveValue('climat et santé');
  await expect(page.locator('.result-card')).toHaveCount(10);
  await expect(page.locator('#search-history-list li')).toHaveCount(1);
  await page.locator('#clear-search-history').click();
  await expect(page.locator('#search-history')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('biblioia-search-history'))).toBeNull();
});

test('les filtres type et accès libre mettent à jour les cartes et le compteur', async ({ page }) => {
  await mockOpenAlex(page);
  await page.getByRole('searchbox').fill('climat');
  await page.getByRole('button', { name: /rechercher/i }).click();
  await expect(page.locator('.result-card')).toHaveCount(10);
  await page.locator('#type-filter').selectOption('article');
  await expect(page.locator('.result-card')).toHaveCount(5);
  await page.locator('#oa-filter').check();
  await expect(page.locator('.result-card')).toHaveCount(0);
  await expect(page.locator('#result-count')).toHaveText('0 résultats affichés');
});

test('normalise les types OpenAlex et affiche leurs catégories en français', async ({ page }) => {
  const typeSamples = [['article', 'Article scientifique'], ['book', 'Livre'], ['book-chapter', 'Chapitre de livre'], ['dissertation', 'Mémoire / thèse'], ['preprint', 'Prépublication'], ['dataset', 'Jeu de données'], ['type-inconnu', 'Autre publication']];
  await page.route('https://api.openalex.org/works**', async route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ meta: { count: typeSamples.length, next_cursor: null }, results: typeSamples.map(([type], i) => ({ id: `https://openalex.org/TYPE${i}`, display_name: `Test type ${i}`, type, publication_year: 2024, authorships: [], primary_location: { source: { display_name: 'Source de test' } }, open_access: { is_oa: false } })) }),
  }));
  await page.getByRole('searchbox').fill('types');
  await page.getByRole('button', { name: /rechercher/i }).click();
  await expect(page.locator('.result-card')).toHaveCount(typeSamples.length);
  for (const [, label] of typeSamples) {
    await expect(page.locator('.result-type').filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\\]\\]/g, '\\\\$&')}$`) })).toHaveCount(1);
  }
  await expect(page.locator('#type-filter option')).toHaveCount(6);
  await expect(page.locator('#type-filter option').allTextContents()).resolves.toEqual(['Tous les types', 'Articles', 'Livres', 'Chapitres de livre', 'Mémoires / thèses', 'Prépublications']);
  await expect(page.locator('.result-type').filter({ hasText: /^Jeu de données$/ })).toHaveCount(1);
  await expect(page.locator('.result-type').filter({ hasText: /^Autre publication$/ })).toHaveCount(1);
});

test('filtre Mes sources reconnaît catégories actuelles et anciens enregistrements', async ({ page }) => {
  const items = [
    { id: 'article', title: 'Article sauvegardé', type: 'Article scientifique', rawType: 'article' },
    { id: 'book', title: 'Livre sauvegardé', type: 'Livre', rawType: 'book' },
    { id: 'chapter', title: 'Chapitre sauvegardé', type: 'Chapitre de livre', rawType: 'book-chapter' },
    { id: 'thesis', title: 'Thèse sauvegardée', type: 'Mémoire / thèse', rawType: 'dissertation' },
    { id: 'preprint', title: 'Prépublication sauvegardée', type: 'Prépublication', rawType: 'preprint' },
    { id: 'dataset', title: 'Jeu de données sauvegardé', type: 'Jeu de données', rawType: 'dataset' },
    { id: 'legacy-article', title: 'Ancien article', type: 'Article scientifique' },
  ];
  await openSourcesWithSavedItems(page, items);
  const list = page.locator('#saved-list');
  await expect(list.locator('.saved-card')).toHaveCount(items.length);
  for (const [value, expected] of [['article', 2], ['book', 1], ['book-chapter', 1], ['dissertation', 1], ['preprint', 1], ['other', 1]]) {
    await page.locator('#saved-type-filter').selectOption(value);
    await expect(list.locator('.saved-card')).toHaveCount(expected);
  }
  await page.locator('#saved-type-filter').selectOption('all');
  await expect(list.locator('.saved-card')).toHaveCount(items.length);
});

test('enregistre une source dans plusieurs dossiers et conserve les choix', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('biblioia-libraries', JSON.stringify([{ id: 'lib-a', name: 'Société' }, { id: 'lib-b', name: 'Éducation' }])));
  await page.reload();
  await mockOpenAlex(page);
  await page.getByRole('searchbox').fill('climat');
  await page.getByRole('button', { name: /rechercher/i }).click();
  await page.locator('.save-btn').first().click();
  const dialog = page.locator('#save-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.library-check-option')).toHaveCount(3);
  await dialog.locator('#save-library-lib-a').check();
  await dialog.locator('#save-library-lib-b').check();
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  const entry = await page.evaluate(() => JSON.parse(localStorage.getItem('biblioia-saved'))[0]);
  expect(entry.libraryIds).toEqual(['lib-a', 'lib-b']);
  await expect(page.locator('.saved-library-badge')).toHaveCount(2);
  await expect(page.locator('.save-btn').first()).toHaveText('Désenregistrer');
});

test('crée un dossier depuis la fenêtre, le coche, puis enregistre', async ({ page }) => {
  await mockOpenAlex(page);
  await page.getByRole('searchbox').fill('climat');
  await page.getByRole('button', { name: /rechercher/i }).click();
  await page.locator('.save-btn').first().click();
  const dialog = page.locator('#save-dialog');
  await dialog.locator('#new-library-name').fill('Recherche climat');
  await dialog.locator('#create-library-inline').click();
  await expect(dialog.locator('#save-library-options')).toContainText('Recherche climat');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  const data = await page.evaluate(() => ({ saved: JSON.parse(localStorage.getItem('biblioia-saved')), libraries: JSON.parse(localStorage.getItem('biblioia-libraries')) }));
  expect(data.saved[0].libraryIds).toContain(data.libraries[0].id);
  await expect(page.locator('.saved-library-badge')).toContainText('Recherche climat');
});

test('Mes sources recherche sans tenir compte des accents et du type', async ({ page }) => {
  await openSourcesWithSavedItems(page, [
    { id: 'a', title: 'Étude du climat', type: 'Article scientifique', authors: ['Émile Durand'], description: 'Résumé sur la biodiversité' },
    { id: 'b', title: 'Sociologie numérique', type: 'Livre', authors: ['Alice Martin'], description: 'Étude des usages' },
  ]);
  const list = page.locator('#saved-list');
  await page.locator('#saved-search').fill('emile');
  await expect(list.locator('.saved-card')).toHaveCount(1);
  await expect(list).toContainText('Étude du climat');
  await page.locator('#saved-search').fill('biodiversite');
  await expect(list.locator('.saved-card')).toHaveCount(1);
  await page.locator('#saved-search').fill('aucun résultat');
  await expect(list.locator('.saved-card')).toHaveCount(0);
  await expect(page.locator('#empty-saved h2')).toHaveText('Aucune source trouvée');
});

test('déplace une source entre bibliothèques et persiste son classement', async ({ page }) => {
  await openSourcesWithSavedItems(page, [{ id: 'source-1', title: 'Source à déplacer', type: 'Article scientifique', libraryId: 'lib-a' }], [
    { id: 'lib-a', name: 'Dossier A' }, { id: 'lib-b', name: 'Dossier B' },
  ]);
  await page.locator('[data-library="lib-a"]').click();
  const move = page.locator('.move-source');
  await expect(move).toHaveValue('lib-a');
  await move.selectOption('lib-b');
  await expect(page.locator('.saved-card')).toHaveCount(0);
  await expect(page.evaluate(() => JSON.parse(localStorage.getItem('biblioia-saved'))[0].libraryId)).resolves.toBe('lib-b');
  await page.locator('[data-library="lib-b"]').click();
  await expect(page.locator('.saved-card')).toHaveCount(1);
  await expect(page.locator('.relevance')).toContainText('Dossier B');
});

test('exporte les références filtrées en APA et MLA', async ({ page }) => {
  await openSourcesWithSavedItems(page, [
    { id: 'apa', title: 'Étude importante.', year: 2024, authors: ['Alice Martin'], venue: 'Revue Exemple', url: 'https://example.org/a', type: 'Article scientifique' },
    { id: 'autre', title: 'Autre ouvrage', year: 2020, authors: ['Bob Durand'], venue: 'Éditions Test', url: 'https://example.org/b', type: 'Livre' },
  ]);
  await page.locator('#saved-search').fill('étude');
  await page.evaluate(() => {
    window.__clipboardText = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__clipboardText = text; } } });
  });
  await page.locator('#copy-bibliography').click();
  await expect(page.locator('#bibliography-status')).toHaveText('Références copiées !');
  let clipboard = await page.evaluate(() => window.__clipboardText);
  expect(clipboard).toContain('Martin, A. (2024). Étude importante. Revue Exemple. https://example.org/a');
  expect(clipboard).not.toContain('Autre ouvrage');
  await page.locator('#citation-style').selectOption('mla');
  await page.locator('#copy-bibliography').click();
  clipboard = await page.evaluate(() => window.__clipboardText);
  expect(clipboard).toContain('Alice Martin. “Étude importante.” Revue Exemple, 2024, https://example.org/a.');
  expect(clipboard).not.toContain('Autre ouvrage');
});

test('affiche une erreur récupérable quand l’API échoue', async ({ page }) => {
  await page.route('https://api.openalex.org/works**', route => route.fulfill({ status: 503, body: 'Service indisponible' }));
  await page.getByRole('searchbox').fill('recherche de test');
  await page.getByRole('button', { name: /rechercher/i }).click();
  await expect(page.locator('#result-count')).toHaveText('Recherche indisponible');
  await expect(page.locator('#results')).toContainText('Vérifie ta connexion et réessaie');
  await expect(page.getByRole('button', { name: /rechercher/i })).toBeEnabled();
});
