import {initIngredientSearch} from './ingredient-search.js';

const $ = selector => document.querySelector(selector);
const searchForm = $('#search-form');
let user = null, selectedRecipe = null, cooking = null;
let loadSequence = 0;
let activeFilters = new URLSearchParams({sort: 'id'});
let displayedPage = null;
let savingProgress = false;
const cookingStates = {in_progress: 'In progress', paused: 'Paused', completed: 'Completed', cancelled: 'Cancelled'};
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function notify(message = '') { $('#notice').textContent = message; }
// The API returns these messages in Chinese. Translate them for display.
const apiMessages = new Map([
  ['请先登录', 'Please sign in to continue.'],
  ['登录已过期', 'Your session has expired. Please sign in again.'],
  ['邮箱格式不正确', 'Enter a valid email address.'],
  ['邮箱或密码错误', 'Incorrect email or password.'],
  ['请检查必填项、长度和数值范围', 'Check the required fields, text lengths and numeric ranges.'],
  ['数据重复或不符合约束', 'This entry already exists or contains invalid data.'],
  ['食谱不存在或已下架', 'This recipe does not exist or is no longer published.'],
  ['食谱不存在', 'Recipe not found.'],
  ['排序参数无效', 'Choose a valid sort order.'],
  ['请至少选择一种食材', 'Select at least one ingredient.'],
  ['分页偏移超出 SQLite 整数范围', 'The requested page number is too large.'],
  ['没有可用步骤', 'This recipe has no cooking steps.'],
  ['进度状态无效', 'Invalid cooking status.'],
  ['记录不存在', 'Cooking record not found.'],
  ['步骤超出范围', 'That step is outside the range for this recipe.'],
  ['已结束的记录不能修改', 'This cooking session has ended and can no longer be changed.'],
  ['进度已变更，请刷新后重试', 'Your cooking progress has changed. Refresh the page and try again.'],
  ['状态无效', 'Invalid recipe status.'],
]);

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      ...options,
      headers: {'Content-Type': 'application/json', 'X-Requested-With': 'recipe-platform', ...options.headers},
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Network error. Check your connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) { user = null; updateAccount(); }
    if (response.status >= 500) throw new Error('The service is temporarily unavailable. Please try again later.');
    if (data?.code === 'CSRF_REJECTED') throw new Error('Refresh the page and try again.');
    if (response.status === 403) throw new Error('Your account does not have permission to do this.');
    const message = typeof data?.message === 'string' ? data.message : '';
    if (message?.startsWith('未知食材 ID')) {
      throw new Error('Some selected ingredients are no longer available. Please select them again.');
    }
    const fallback = message && !/\p{Script=Han}/u.test(message) ? message : 'Request failed. Please try again.';
    throw new Error(apiMessages.get(message) || fallback);
  }
  if (data === null) throw new Error('The request could not be completed. Please try again.');
  return data;
}
function updateAccount() {
  $('#account').textContent = user ? user.email : 'Sign in / Register';
  $('#logout').hidden = !user;
  $('#admin').hidden = user?.role !== 'admin';
}
function requireLogin() {
  if (user) return true;
  $('#auth-error').textContent = 'Please sign in to continue.';
  $('#auth-dialog').showModal();
  return false;
}
function showSection(id) {
  for (const name of ['browse', 'personal', 'administration', 'ingredient-search']) $(`#${name}`).hidden = name !== id;
  for (const [section, button] of Object.entries({browse:'home', personal:'my', administration:'admin', 'ingredient-search':'ingredient-nav'})) {
    if (section === id) $(`#${button}`).setAttribute('aria-current', 'page');
    else $(`#${button}`).removeAttribute('aria-current');
  }
  notify();
}
function formatDuration(seconds) {
  if (seconds == null) return 'Time unknown';
  const totalMinutes = Math.ceil(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
}
// Match source categories rather than words in the recipe title. More specific
// categories come first so "Spaghetti Sauce" and "Bean Soup" keep their themes.
const coverCategories = [
  ['drink', /\b(beverages?|smoothies?|shakes?|drinks?|tea|coffee|punch)\b/i],
  ['sauce', /\b(sauces?|grav(y|ies)|dressings?|chutneys?|spreads?|jellies|jams?)\b/i],
  ['pie', /\b(pies?|tarts?|desserts?|cookies?|cheesecakes?|cakes?|candy|pudding|ice cream)\b/i],
  ['bread', /\b(breads?|biscuits?|scones?|muffins?)\b/i],
  ['pot', /\b(soups?|stews?|chowders?|casseroles?|curries|curry|crock pot|one dish meal|pressure cooker|gumbo|stocks?)\b/i],
  ['fish', /^(fish|whitefish|catfish|salmon|tuna|cod|trout|bass|perch|halibut|tilapia|mahi mahi|orange roughy|seafood|crab|lobster|crawfish|shrimp|mussels|oysters|squid|octopus)\b/i],
  ['skillet', /\b(meat|meatballs?|meatloaf|steak|beef|pork|ham|chicken|poultry|turkey|duck|lamb|veal|roast|stir fry|grill)\b/i],
  ['produce', /\b(vegetables?|greens|potato(es)?|onions?|artichokes?|peppers?|carrots?|tomatoes|broccoli|cauliflower|spinach|cabbage|chard|beans?|avocado|fruits?|berries|apples?|pears?|plums?|melons?|lemon|lime|citrus|pineapple|mango|strawberry|coconut|cranberries|cherries|grapes|pumpkin)\b/i],
];

function recipeImage(recipe, detail = false) {
  const theme = coverCategories.find(([, category]) => category.test(recipe.category_name || ''))?.[0] || 'table';
  const cover = node('div', undefined, 'recipe-illustration');
  cover.dataset.cover = theme;
  const art = node('img');
  art.alt = '';
  art.loading = detail ? 'eager' : 'lazy';
  art.src = `covers/${theme}.webp`;
  cover.append(art);
  if (detail) cover.append(node('span', 'Category illustration'));
  if (!recipe.image_url?.trim()) return cover;

  // Keep the local illustration visible until a source photo actually loads.
  const image = node('img', undefined, 'loading-photo');
  image.alt = detail ? recipe.name : '';
  image.loading = art.loading;
  image.referrerPolicy = 'no-referrer';
  image.onload = () => {
    image.onload = null;
    image.classList.remove('loading-photo');
    cover.replaceWith(image);
  };
  image.onerror = () => image.remove();
  cover.append(image);
  image.src = recipe.image_url;
  return cover;
}
function card(recipe, sort) {
  const button = node('button', undefined, 'card');
  button.type = 'button';
  const content = node('div', undefined, 'card-content');
  const heading = node('div', undefined, 'card-heading');
  heading.append(node('p', recipe.category_name || 'Uncategorized', 'card-category'), node('h3', recipe.name));
  const footer = node('div', undefined, 'card-footer');
  const facts = node('dl', undefined, 'card-facts');
  const duration = node('div', undefined, 'card-duration');
  duration.append(node('dt', 'Total time'), node('dd', formatDuration(recipe.total_seconds)));
  const rating = node('div', undefined, 'card-rating');
  rating.append(node('dt', 'Source rating'), node('dd', recipe.source_rating == null ? 'Not rated' : `${recipe.source_rating} / 5`));
  facts.append(duration, rating);
  footer.append(facts);
  if (sort === 'review_count') {
    const count = recipe.source_review_count;
    footer.append(node('p', count == null ? 'Source review count unknown' : `Source reviews: ${count.toLocaleString('en-US')}`, 'meta'));
  }
  content.append(heading, footer);
  button.append(recipeImage(recipe), content);
  button.onclick = () => openRecipe(recipe.id, button);
  return button;
}
function readSearchFilters() {
  const filters = new URLSearchParams();
  for (const [key, value] of new FormData(searchForm)) {
    const trimmed = value.trim();
    if (trimmed) filters.set(key, trimmed);
  }
  return filters;
}

function updateDraftNote() {
  $('#search-draft-note').hidden = readSearchFilters().toString() === activeFilters.toString();
}

function describeFilters(filters) {
  const labels = [];
  for (const [key, value] of filters) {
    if (key === 'q') labels.push(value);
    else if (key !== 'sort' || value !== 'id') {
      const option = Array.from(searchForm.elements.namedItem(key).options).find(item => item.value === value);
      if (option) labels.push(option.textContent);
    }
  }
  return labels.join(' · ');
}

function updatePager(loading) {
  const pages = displayedPage ? Math.ceil(displayedPage.total / displayedPage.pageSize) : 0;
  const page = displayedPage?.page ?? 1;
  $('#search-pager').hidden = pages === 0;
  $('#page-label').textContent = pages ? `Page ${page.toLocaleString('en-US')} of ${pages.toLocaleString('en-US')}` : '';
  $('#previous').disabled = loading || page <= 1;
  $('#next').disabled = loading || page >= pages;
}

async function loadRecipes(filters = activeFilters, requestedPage = displayedPage?.page ?? 1) {
  const sequence = ++loadSequence;
  const pagerControl = document.activeElement?.closest('#search-pager button');
  const description = describeFilters(filters);
  const searchLabel = description || 'All recipes';
  const status = $('#result-count');
  const cards = $('#recipes');
  const retry = $('#search-retry');
  retry.hidden = true;
  retry.onclick = null;
  cards.setAttribute('aria-busy', 'true');
  updatePager(true);
  if (displayedPage && displayedPage.total > 0) {
    status.textContent = `Loading page ${requestedPage}. Still showing page ${displayedPage.page}…`;
  } else {
    cards.replaceChildren();
    status.textContent = `Searching: ${searchLabel}…`;
  }
  const params = new URLSearchParams(filters);
  params.set('page', requestedPage);
  try {
    const data = await api(`/recipes?${params}`);
    if (sequence !== loadSequence) return;
    const lastPage = Math.ceil(data.total / data.page_size);
    if (lastPage > 0 && data.page > lastPage) return loadRecipes(filters, lastPage);
    const sort = filters.get('sort');
    cards.replaceChildren(...data.items.map(recipe => card(recipe, sort)));
    displayedPage = {page: data.page, pageSize: data.page_size, total: data.total};
    if (!data.total) status.textContent = 'No recipes found. Try a different keyword or fewer filters.';
    else status.textContent = description ? `Recipes found: ${data.total.toLocaleString('en-US')} (${description})` : 'All recipes';
  } catch {
    if (sequence !== loadSequence) return;
    if (displayedPage && displayedPage.total > 0) {
      status.textContent = `Could not load page ${requestedPage}. Still showing page ${displayedPage.page}.`;
      retry.textContent = `Retry page ${requestedPage}`;
    } else {
      status.textContent = `Search failed: ${searchLabel}.`;
      retry.textContent = 'Retry';
    }
    retry.onclick = () => loadRecipes(filters, requestedPage);
    retry.hidden = false;
  } finally {
    if (sequence === loadSequence) {
      cards.setAttribute('aria-busy', 'false');
      updatePager(false);
      if (pagerControl && document.activeElement === document.body) {
        const target = !retry.hidden ? retry : $('#search-pager button:enabled');
        (pagerControl.disabled ? target : pagerControl)?.focus({preventScroll: true});
      }
    }
  }
}
function action(text, callback) {
  const button = node('button', text);
  button.onclick = async () => {
    button.disabled = true;
    try { await callback(button); } catch (error) { alert(error.message); }
    finally { button.disabled = false; }
  };
  return button;
}
const detailDialog = $('#detail-dialog');
const detailBody = $('#detail-body');
let detailSequence = 0;
let detailOpener = null;

function nutritionSection(nutrition) {
  const names = {
    Calories: 'Calories', FatContent: 'Fat', SaturatedFatContent: 'Saturated fat',
    CholesterolContent: 'Cholesterol', SodiumContent: 'Sodium', CarbohydrateContent: 'Carbohydrates',
    FiberContent: 'Dietary fiber', SugarContent: 'Sugar', ProteinContent: 'Protein',
  };
  const values = node('dl');
  for (const [key, label] of Object.entries(names)) {
    const value = nutrition?.[key];
    if (value == null || String(value).trim() === '') continue;
    values.append(node('dt', label), node('dd', value));
  }
  if (!values.childElementCount) return null;
  const section = node('details', undefined, 'nutrition');
  section.append(node('summary', 'Nutrition information'), values);
  values.append(node('dt', 'Units and serving size'), node('dd', 'Not provided'));
  return section;
}

async function openRecipe(id, opener) {
  const sequence = ++detailSequence;
  if (opener) detailOpener = opener;
  const title = $('#detail-title');
  const root = $('#detail-content');
  const status = $('#detail-status');
  const retry = $('#detail-retry');
  title.textContent = 'Recipe details';
  root.replaceChildren();
  status.textContent = 'Loading recipe details…';
  detailBody.setAttribute('aria-busy', 'true');
  if (document.activeElement === retry) $('#close-detail').focus({preventScroll: true});
  retry.hidden = true;
  retry.onclick = null;
  detailBody.scrollTop = 0;
  if (!detailDialog.open) detailDialog.showModal();
  let recipe;
  try {
    recipe = await api(`/recipes/${id}`);
  } catch (error) {
    if (detailSequence !== sequence || !detailDialog.open) return;
    status.textContent = error.message || 'Could not load this recipe.';
    detailBody.setAttribute('aria-busy', 'false');
    retry.hidden = false;
    retry.onclick = () => openRecipe(id);
    return;
  }
  if (detailSequence !== sequence || !detailDialog.open) return;
  title.textContent = recipe.name;
  status.textContent = '';
  detailBody.setAttribute('aria-busy', 'false');
  const overview = node('div', undefined, 'detail-overview');
  const intro = node('div', undefined, 'detail-intro');
  const meta = node('dl', undefined, 'detail-facts');
  for (const [label, value] of [['Total time', formatDuration(recipe.total_seconds)], ['Servings', recipe.servings || 'Unknown'],
    ['Source rating', recipe.source_rating == null ? 'Not rated' : `${recipe.source_rating} / 5`]]) {
    const fact = node('div');
    fact.append(node('dt', label), node('dd', value));
    meta.append(fact);
  }
  intro.append(meta);
  const actions = node('div', undefined, 'actions');
  const startCooking = action('Start cooking', async () => {
    if (!requireLogin()) return;
    const session = await api(`/recipes/${id}/cooking`, {method: 'POST'});
    if (detailSequence !== sequence || !detailDialog.open) return;
    cooking = session;
    renderCooking(recipe); $('#cook-dialog').showModal();
  });
  startCooking.className = 'primary';
  const favorite = action('Add to favorites', async () => {
    if (!requireLogin()) return;
    await api(`/me/favorites/${id}`, {method: 'PUT'}); alert('Added to favorites.');
  });
  favorite.className = 'favorite-action';
  actions.append(startCooking, favorite);
  intro.append(actions);
  const description = recipe.description?.trim();
  const sourceTemplate = `Make and share this ${recipe.name} recipe from Food.com`;
  if (description && description.replace(/\.$/, '').toLowerCase() !== sourceTemplate.toLowerCase()) {
    intro.append(node('p', description, 'detail-description'));
  }
  overview.append(recipeImage(recipe, true), intro);
  root.append(overview, node('h2', 'Ingredients and quantities'));
  const ingredients = node('ul', undefined, 'ingredient-list');
  ingredients.setAttribute('role', 'list');
  for (const item of recipe.ingredients) {
    const quantity = item.quantity?.trim();
    const line = node('li');
    const amount = node('span', quantity, 'quantity');
    if (!quantity) {
      amount.classList.add('unknown');
      const dash = node('span', '—');
      dash.setAttribute('aria-hidden', 'true');
      amount.append(dash, node('span', 'Quantity unknown', 'visually-hidden'));
    }
    line.append(node('span', item.name, 'ingredient-name'), amount);
    ingredients.append(line);
  }
  root.append(ingredients, node('h2', 'Directions'));
  const steps = node('ol');
  for (const step of recipe.steps) steps.append(node('li', step.instruction));
  root.append(steps);
  const nutrition = nutritionSection(recipe.nutrition);
  if (nutrition) root.append(nutrition);
  root.append(node('h2', 'Community reviews'));
  if (recipe.local_rating.count && recipe.local_rating.average != null) {
    root.append(node('p', `${recipe.local_rating.average.toFixed(1)} / 5 · Ratings: ${recipe.local_rating.count}`, 'meta'));
  }
  const form = node('form');
  const rating = node('select'); rating.setAttribute('aria-label', 'Your rating');
  for (let value = 5; value >= 1; value--) { const option = node('option', `${value} / 5`); option.value = value; rating.append(option); }
  const body = node('textarea'); body.maxLength = 5000; body.placeholder = 'Share how it turned out (optional)'; body.setAttribute('aria-label', 'Your review');
  const submit = node('button', 'Save review'); submit.className = 'primary';
  form.append(rating, body, submit);
  form.onsubmit = async event => {
    event.preventDefault(); if (!requireLogin()) return;
    submit.disabled = true;
    try {
      await api(`/recipes/${id}/review`, {method: 'PUT', body: JSON.stringify({rating: Number(rating.value), body: body.value})});
      if (detailSequence === sequence && detailDialog.open) await openRecipe(id);
    }
    catch (error) { alert(error.message); } finally { submit.disabled = false; }
  };
  root.append(form);
  for (const review of recipe.reviews) root.append(node('div', `${review.rating} / 5 · ${review.body || 'Rating only'}`, 'review'));
  if (recipe.source_reviews.length) root.append(node('h2', 'Source reviews'));
  for (const review of recipe.source_reviews) root.append(node('div', `${review.rating == null ? 'Not rated' : `${review.rating} / 5`} · ${review.body || 'Rating only'}`, 'review'));
  if (user) {
    try {
      const mine = (await api('/me/reviews')).find(review => review.recipe_id === id);
      if (mine) { rating.value = mine.rating; body.value = mine.body || ''; }
    } catch { /* Public details remain available if the session expires. */ }
  }
}
async function personal() {
  if (!requireLogin()) return;
  showSection('personal');
  try {
    const [favorites, reviews, history] = await Promise.all([api('/me/favorites'), api('/me/reviews'), api('/me/cooking')]);
    $('#favorites').replaceChildren();
    if (!favorites.length) $('#favorites').append(node('p', 'No favorites yet.'));
    for (const recipe of favorites) {
      const row = node('div', undefined, 'row');
      row.append(node('span', `${recipe.name}${recipe.status !== 'published' ? ' (unpublished)' : ''}`));
      if (recipe.status === 'published') row.append(action('View', button => openRecipe(recipe.id, button)));
      row.append(action('Remove from favorites', async () => { await api(`/me/favorites/${recipe.id}`, {method: 'DELETE'}); await personal(); }));
      $('#favorites').append(row);
    }
    $('#my-reviews').replaceChildren(...reviews.map(review => {
      const row = node('div', undefined, 'row');
      row.append(node('span', `${review.name} · ${review.rating} / 5 · ${review.body || ''}`), action('Edit', button => openRecipe(review.recipe_id, button)), action('Delete review', async () => { await api(`/recipes/${review.recipe_id}/review`, {method: 'DELETE'}); await personal(); }));
      return row;
    }));
    $('#history').replaceChildren(...history.map(session => {
      const row = node('div', undefined, 'row');
      row.append(node('span', `${session.name} · Step ${session.current_step} · ${cookingStates[session.status]}`));
      if (!['completed', 'cancelled'].includes(session.status)) row.append(action('Resume', async () => {
        const recipe = await api(`/recipes/${session.recipe_id}`); cooking = session; renderCooking(recipe); $('#cook-dialog').showModal();
      }));
      return row;
    }));
  } catch (error) { notify(error.message); }
}
function renderCooking(recipe) {
  selectedRecipe = recipe;
  $('#cook-title').textContent = recipe.name;
  $('#cook-position').textContent = `Step ${cooking.current_step} of ${recipe.steps.length} · ${cookingStates[cooking.status]}`;
  $('#cook-instruction').textContent = recipe.steps[cooking.current_step - 1]?.instruction || 'No instructions available.';
  const ended = ['completed', 'cancelled'].includes(cooking.status);
  $('#step-back').disabled = ended || cooking.current_step <= 1;
  $('#step-next').disabled = ended || cooking.current_step >= recipe.steps.length;
  $('#pause').disabled = ended; $('#complete').disabled = ended;
  $('#pause').textContent = cooking.status === 'paused' ? 'Resume' : 'Pause';
}
async function saveProgress(step, status) {
  if (savingProgress) return;
  savingProgress = true;
  try {
    cooking = await api(`/me/cooking/${cooking.id}`, {method: 'PATCH', body: JSON.stringify({current_step: step, status, version: cooking.version})});
    renderCooking(selectedRecipe);
  } catch (error) { alert(error.message); }
  finally { savingProgress = false; }
}
$('#step-back').onclick = () => saveProgress(cooking.current_step - 1, 'in_progress');
$('#step-next').onclick = () => saveProgress(cooking.current_step + 1, 'in_progress');
$('#pause').onclick = () => saveProgress(cooking.current_step, cooking.status === 'paused' ? 'in_progress' : 'paused');
$('#complete').onclick = () => saveProgress(cooking.current_step, 'completed');
$('#close-cook').onclick = () => { $('#cook-dialog').close(); if (!$('#personal').hidden) personal(); };
function closeDetail() {
  if (!detailDialog.open) return;
  ++detailSequence;
  const opener = detailOpener;
  detailOpener = null;
  detailDialog.close();
  if (opener?.isConnected) {
    // Closing during a detail request can leave the trigger disabled.
    opener.disabled = false;
    opener.focus({preventScroll: true});
  }
}
$('#close-detail').onclick = closeDetail;
detailDialog.addEventListener('cancel', event => { event.preventDefault(); closeDetail(); });
$('#close-auth').onclick = () => $('#auth-dialog').close();
$('#home').onclick = () => { showSection('browse'); loadRecipes(); };
$('#brand').onclick = event => { event.preventDefault(); $('#home').click(); window.scrollTo(0, 0); };
const ingredientSearch = initIngredientSearch({api, openRecipe});
$('#ingredient-nav').onclick = () => { showSection('ingredient-search'); ingredientSearch.activate(); };
$('#my').onclick = personal;
$('#account').onclick = () => { if (user) personal(); else $('#auth-dialog').showModal(); };
$('#auth-form').onsubmit = async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  try {
    user = await api(`/auth/${event.submitter.value}`, {method: 'POST', body: JSON.stringify(values)});
    updateAccount(); $('#auth-dialog').close(); $('#auth-form').reset(); notify(event.submitter?.value === 'register' ? 'Registration successful.' : 'Signed in.');
  } catch (error) { $('#auth-error').textContent = error.message; }
};
$('#logout').onclick = async () => {
  try { await api('/auth/logout', {method: 'POST'}); user = null; updateAccount(); showSection('browse'); }
  catch (error) { notify(error.message); }
};
$('#admin').onclick = async () => {
  showSection('administration');
  const history = $('#import-history');
  history.replaceChildren();
  try {
    const imports = await api('/admin/imports');
    const statuses = {running: 'In progress', succeeded: 'Completed', failed: 'Failed'};
    if (!imports.length) history.append(node('p', 'No import history yet.'));
    for (const entry of imports) {
      const line = node('p', `Batch ${entry.id} · ${entry.started_at} UTC · ${statuses[entry.status] || 'Unknown status'}`);
      let report;
      try { report = JSON.parse(entry.report_json); } catch { /* Older batches may have no usable summary. */ }
      if (Number.isInteger(report?.recipes)) line.append(` · Recipes: ${report.recipes.toLocaleString('en-US')}`);
      if (Number.isInteger(report?.source_reviews)) line.append(` · Source reviews: ${report.source_reviews.toLocaleString('en-US')}`);
      history.append(line);
    }
  }
  catch (error) { notify(error.message); }
};
$('#status-form').onsubmit = async event => {
  event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget));
  try { await api(`/admin/recipes/${values.id}`, {method: 'PATCH', body: JSON.stringify({status: values.status})}); notify('Status updated.'); }
  catch (error) { notify(error.message); }
};
searchForm.oninput = updateDraftNote;
searchForm.onchange = updateDraftNote;
$('#filter-toggle').onclick = event => {
  const toggle = event.currentTarget;
  toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
};
searchForm.onsubmit = event => {
  event.preventDefault();
  activeFilters = readSearchFilters();
  displayedPage = null;
  updateDraftNote();
  loadRecipes(activeFilters, 1);
};
$('#previous').onclick = () => loadRecipes(activeFilters, displayedPage.page - 1);
$('#next').onclick = () => loadRecipes(activeFilters, displayedPage.page + 1);
async function init() {
  try { user = await api('/auth/me'); } catch { user = null; }
  updateAccount();
  try {
    const categories = await api('/categories');
    const select = $('[name=category_id]');
    for (const category of categories) {
      // The source taxonomy also contains durations such as "< 4 Hours".
      if (/^<\s*\d+\s*(?:mins?|minutes?|hrs?|hours?)$/i.test(category.name.trim())) continue;
      select.add(new Option(category.name, category.id));
    }
  } catch (error) { notify(error.message); }
  if (loadSequence === 0) await loadRecipes();
}
init();

