import {initIngredientSearch} from './ingredient-search.js';

const $ = selector => document.querySelector(selector);
const searchForm = $('#search-form');
let user = null, selectedRecipe = null, cooking = null;
let loadSequence = 0;
let activeFilters = new URLSearchParams({sort: 'id'});
let displayedPage = null;
let savingProgress = false;
const cookingStates = {in_progress: '烹饪中', paused: '已暂停', completed: '已完成', cancelled: '已取消'};
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function notify(message = '') { $('#notice').textContent = message; }
async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      ...options,
      headers: {'Content-Type': 'application/json', 'X-Requested-With': 'recipe-platform', ...options.headers},
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('网络连接失败，请重试');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) { user = null; updateAccount(); }
    if (response.status >= 500) throw new Error('暂时无法加载，请稍后重试');
    if (data?.code === 'CSRF_REJECTED') throw new Error('请刷新页面后重试');
    if (response.status === 403) throw new Error('当前账号无法执行此操作');
    throw new Error(data?.message || '请求失败，请重试');
  }
  if (data === null) throw new Error('请求未完成，请重试');
  return data;
}
function updateAccount() {
  $('#account').textContent = user ? user.email : '登录 / 注册';
  $('#logout').hidden = !user;
  $('#admin').hidden = user?.role !== 'admin';
}
function requireLogin() {
  if (user) return true;
  $('#auth-error').textContent = '请先登录，再继续操作';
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
  if (seconds == null) return '时长未知';
  const totalMinutes = Math.ceil(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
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
  if (detail) cover.append(node('span', '分类插画'));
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
  heading.append(node('p', recipe.category_name || '未分类', 'card-category'), node('h3', recipe.name));
  const footer = node('div', undefined, 'card-footer');
  const facts = node('dl', undefined, 'card-facts');
  const duration = node('div', undefined, 'card-duration');
  duration.append(node('dt', '总时长'), node('dd', formatDuration(recipe.total_seconds)));
  const rating = node('div', undefined, 'card-rating');
  rating.append(node('dt', '来源评分'), node('dd', recipe.source_rating == null ? '暂无评分' : `${recipe.source_rating} / 5`));
  facts.append(duration, rating);
  footer.append(facts);
  if (sort === 'review_count') {
    const count = recipe.source_review_count;
    footer.append(node('p', count == null ? '来源评价数未知' : `${count.toLocaleString()} 条来源评价`, 'meta'));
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
  $('#page-label').textContent = pages ? `第 ${page.toLocaleString('zh-CN')} 页 / 共 ${pages.toLocaleString('zh-CN')} 页` : '';
  $('#previous').disabled = loading || page <= 1;
  $('#next').disabled = loading || page >= pages;
}

async function loadRecipes(filters = activeFilters, requestedPage = displayedPage?.page ?? 1) {
  const sequence = ++loadSequence;
  const pagerControl = document.activeElement?.closest('#search-pager button');
  const description = describeFilters(filters);
  const searchLabel = description || '全部食谱';
  const status = $('#result-count');
  const cards = $('#recipes');
  const retry = $('#search-retry');
  retry.hidden = true;
  retry.onclick = null;
  cards.setAttribute('aria-busy', 'true');
  updatePager(true);
  if (displayedPage && displayedPage.total > 0) {
    status.textContent = `正在加载第 ${requestedPage} 页，当前显示第 ${displayedPage.page} 页…`;
  } else {
    cards.replaceChildren();
    status.textContent = `正在搜索 ${searchLabel}…`;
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
    if (!data.total) status.textContent = '没有找到符合条件的食谱，可更换关键词或放宽筛选。';
    else status.textContent = description ? `找到 ${data.total.toLocaleString()} 道食谱（${description}）` : '全部食谱';
  } catch {
    if (sequence !== loadSequence) return;
    if (displayedPage && displayedPage.total > 0) {
      status.textContent = `第 ${requestedPage} 页加载失败，当前仍显示第 ${displayedPage.page} 页。`;
      retry.textContent = `重试第 ${requestedPage} 页`;
    } else {
      status.textContent = `搜索 ${searchLabel} 失败。`;
      retry.textContent = '重试';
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
    Calories: '热量', FatContent: '脂肪', SaturatedFatContent: '饱和脂肪',
    CholesterolContent: '胆固醇', SodiumContent: '钠', CarbohydrateContent: '碳水化合物',
    FiberContent: '膳食纤维', SugarContent: '糖', ProteinContent: '蛋白质',
  };
  const values = node('dl');
  for (const [key, label] of Object.entries(names)) {
    const value = nutrition?.[key];
    if (value == null || String(value).trim() === '') continue;
    values.append(node('dt', label), node('dd', value));
  }
  if (!values.childElementCount) return null;
  const section = node('details', undefined, 'nutrition');
  section.append(node('summary', '营养信息'), values);
  values.append(node('dt', '单位与对应份量'), node('dd', '未提供'));
  return section;
}

async function openRecipe(id, opener) {
  const sequence = ++detailSequence;
  if (opener) detailOpener = opener;
  const title = $('#detail-title');
  const root = $('#detail-content');
  const status = $('#detail-status');
  const retry = $('#detail-retry');
  title.textContent = '食谱详情';
  root.replaceChildren();
  status.textContent = '正在加载食谱详情…';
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
    status.textContent = error.message || '暂时无法加载食谱';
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
  for (const [label, value] of [['总时长', formatDuration(recipe.total_seconds)], ['份数', recipe.servings || '未知'],
    ['来源评分', recipe.source_rating == null ? '暂无' : `${recipe.source_rating} / 5`]]) {
    const fact = node('div');
    fact.append(node('dt', label), node('dd', value));
    meta.append(fact);
  }
  intro.append(meta);
  const actions = node('div', undefined, 'actions');
  const startCooking = action('开始烹饪', async () => {
    if (!requireLogin()) return;
    const session = await api(`/recipes/${id}/cooking`, {method: 'POST'});
    if (detailSequence !== sequence || !detailDialog.open) return;
    cooking = session;
    renderCooking(recipe); $('#cook-dialog').showModal();
  });
  startCooking.className = 'primary';
  const favorite = action('收藏', async () => {
    if (!requireLogin()) return;
    await api(`/me/favorites/${id}`, {method: 'PUT'}); alert('已收藏');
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
  root.append(overview, node('h2', '食材与用量'));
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
      amount.append(dash, node('span', '用量未知', 'visually-hidden'));
    }
    line.append(node('span', item.name, 'ingredient-name'), amount);
    ingredients.append(line);
  }
  root.append(ingredients, node('h2', '制作步骤'));
  const steps = node('ol');
  for (const step of recipe.steps) steps.append(node('li', step.instruction));
  root.append(steps);
  const nutrition = nutritionSection(recipe.nutrition);
  if (nutrition) root.append(nutrition);
  root.append(node('h2', '本站评价'));
  if (recipe.local_rating.count && recipe.local_rating.average != null) {
    root.append(node('p', `${recipe.local_rating.average.toFixed(1)} / 5 · ${recipe.local_rating.count} 人评分`, 'meta'));
  }
  const form = node('form');
  const rating = node('select'); rating.setAttribute('aria-label', '我的评分');
  for (let value = 5; value >= 1; value--) { const option = node('option', `${value} 分`); option.value = value; rating.append(option); }
  const body = node('textarea'); body.maxLength = 5000; body.placeholder = '分享你的制作体验（可选）'; body.setAttribute('aria-label', '评价内容');
  const submit = node('button', '保存评价'); submit.className = 'primary';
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
  for (const review of recipe.reviews) root.append(node('div', `${review.rating} / 5 · ${review.body || '仅评分'}`, 'review'));
  if (recipe.source_reviews.length) root.append(node('h2', '来源评论'));
  for (const review of recipe.source_reviews) root.append(node('div', `${review.rating == null ? '未评分' : `${review.rating} / 5`} · ${review.body || '仅评分'}`, 'review'));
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
    if (!favorites.length) $('#favorites').append(node('p', '暂无收藏'));
    for (const recipe of favorites) {
      const row = node('div', undefined, 'row');
      row.append(node('span', `${recipe.name}${recipe.status !== 'published' ? '（已下架）' : ''}`));
      if (recipe.status === 'published') row.append(action('查看', button => openRecipe(recipe.id, button)));
      row.append(action('取消收藏', async () => { await api(`/me/favorites/${recipe.id}`, {method: 'DELETE'}); await personal(); }));
      $('#favorites').append(row);
    }
    $('#my-reviews').replaceChildren(...reviews.map(review => {
      const row = node('div', undefined, 'row');
      row.append(node('span', `${review.name} · ${review.rating} 分 · ${review.body || ''}`), action('编辑', button => openRecipe(review.recipe_id, button)), action('删除评价', async () => { await api(`/recipes/${review.recipe_id}/review`, {method: 'DELETE'}); await personal(); }));
      return row;
    }));
    $('#history').replaceChildren(...history.map(session => {
      const row = node('div', undefined, 'row');
      row.append(node('span', `${session.name} · 第 ${session.current_step} 步 · ${cookingStates[session.status]}`));
      if (!['completed', 'cancelled'].includes(session.status)) row.append(action('恢复', async () => {
        const recipe = await api(`/recipes/${session.recipe_id}`); cooking = session; renderCooking(recipe); $('#cook-dialog').showModal();
      }));
      return row;
    }));
  } catch (error) { notify(error.message); }
}
function renderCooking(recipe) {
  selectedRecipe = recipe;
  $('#cook-title').textContent = recipe.name;
  $('#cook-position').textContent = `第 ${cooking.current_step} / ${recipe.steps.length} 步 · ${cookingStates[cooking.status]}`;
  $('#cook-instruction').textContent = recipe.steps[cooking.current_step - 1]?.instruction || '暂无步骤';
  const ended = ['completed', 'cancelled'].includes(cooking.status);
  $('#step-back').disabled = ended || cooking.current_step <= 1;
  $('#step-next').disabled = ended || cooking.current_step >= recipe.steps.length;
  $('#pause').disabled = ended; $('#complete').disabled = ended;
  $('#pause').textContent = cooking.status === 'paused' ? '继续' : '暂停';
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
    updateAccount(); $('#auth-dialog').close(); $('#auth-form').reset(); notify(event.submitter?.value === 'register' ? '注册成功' : '已登录');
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
    const statuses = {running: '进行中', succeeded: '已完成', failed: '失败'};
    if (!imports.length) history.append(node('p', '暂无导入记录'));
    for (const entry of imports) {
      const line = node('p', `第 ${entry.id} 批 · ${entry.started_at} UTC · ${statuses[entry.status] || '状态未知'}`);
      let report;
      try { report = JSON.parse(entry.report_json); } catch { /* Older batches may have no usable summary. */ }
      if (Number.isInteger(report?.recipes)) line.append(` · ${report.recipes.toLocaleString()} 道食谱`);
      if (Number.isInteger(report?.source_reviews)) line.append(` · ${report.source_reviews.toLocaleString()} 条来源评论`);
      history.append(line);
    }
  }
  catch (error) { notify(error.message); }
};
$('#status-form').onsubmit = async event => {
  event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget));
  try { await api(`/admin/recipes/${values.id}`, {method: 'PATCH', body: JSON.stringify({status: values.status})}); notify('状态已更新'); }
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

