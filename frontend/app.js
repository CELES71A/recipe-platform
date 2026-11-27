import {initIngredientSearch} from './ingredient-search.js';

const $ = selector => document.querySelector(selector);
const searchForm = $('#search-form');
let user = null, selectedRecipe = null, cooking = null;
let loadSequence = 0;
let activeFilters = new URLSearchParams({sort: 'id'});
let displayedPage = null;
let savingProgress = false;
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function notify(message = '') { $('#notice').textContent = message; }
async function api(path, options = {}) {
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    headers: {'Content-Type': 'application/json', 'X-Requested-With': 'recipe-platform', ...options.headers},
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) { user = null; updateAccount(); }
    throw new Error(data?.message || '请求失败，请重试');
  }
  if (data === null) throw new Error('服务器响应无效，请重试');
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
function minutes(value) { return value == null ? '时长未知' : `${Math.ceil(value / 60)} 分钟`; }
function recipeImage(url, name = '') {
  const placeholder = () => node('div', '暂无图片', 'placeholder');
  if (!url) return placeholder();
  const image = node('img');
  image.alt = name;
  image.loading = name ? 'eager' : 'lazy';
  image.referrerPolicy = 'no-referrer';
  image.onerror = () => image.replaceWith(placeholder());
  image.src = url;
  return image;
}
function card(recipe) {
  const button = node('button', undefined, 'card');
  button.type = 'button';
  const content = node('div', undefined, 'card-content');
  const rating = recipe.source_rating == null ? '来源暂无评分' : `来源评分 ${recipe.source_rating} / 5`;
  content.append(node('p', recipe.category_name || '未分类', 'card-category'),
    node('h3', recipe.name), node('p', `${minutes(recipe.total_seconds)} · ${rating}`, 'meta'));
  button.append(recipeImage(recipe.image_url), content);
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
  const hasResults = displayedPage !== null && displayedPage.total > 0;
  $('#search-pager').hidden = !hasResults;
  $('#page-label').textContent = hasResults ? `第 ${displayedPage.page} 页` : '';
  $('#previous').disabled = loading || !hasResults || displayedPage.page === 1;
  $('#next').disabled = loading || !hasResults || displayedPage.page * displayedPage.pageSize >= displayedPage.total;
}

async function loadRecipes(filters = activeFilters, requestedPage = displayedPage?.page ?? 1) {
  const sequence = ++loadSequence;
  const pagerButton = document.activeElement?.closest('#search-pager button');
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
    cards.replaceChildren(...data.items.map(card));
    displayedPage = {page: data.page, pageSize: data.page_size, total: data.total};
    status.textContent = data.total
      ? `找到 ${data.total.toLocaleString()} 道食谱${description ? `（${description}）` : ''}`
      : '没有找到符合条件的食谱，可更换关键词或放宽筛选。';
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
      if (pagerButton && document.activeElement === document.body) {
        const target = !retry.hidden ? retry : $('#search-pager button:enabled');
        (pagerButton.disabled ? target : pagerButton)?.focus({preventScroll: true});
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
    const reason = error instanceof TypeError ? '请检查网络连接后重试。' : error.message;
    status.textContent = `食谱详情加载失败。${reason || '请重试。'}`;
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
  for (const [label, value] of [['总时长', minutes(recipe.total_seconds)], ['份数', recipe.servings || '未知'],
    ['来源评分', recipe.source_rating == null ? '暂无' : `${recipe.source_rating} / 5`]]) {
    const fact = node('div');
    fact.append(node('dt', label), node('dd', value));
    meta.append(fact);
  }
  intro.append(meta, node('p', recipe.description || '暂无描述', 'detail-description'));
  const actions = node('div', undefined, 'actions');
  actions.append(action('收藏', async () => {
    if (!requireLogin()) return;
    await api(`/me/favorites/${id}`, {method: 'PUT'}); alert('已保存到默认收藏');
  }), action('开始烹饪', async () => {
    if (!requireLogin()) return;
    const session = await api(`/recipes/${id}/cooking`, {method: 'POST'});
    if (detailSequence !== sequence || !detailDialog.open) return;
    cooking = session;
    renderCooking(recipe); $('#cook-dialog').showModal();
  }));
  intro.append(actions);
  overview.append(recipeImage(recipe.image_url, recipe.name), intro);
  root.append(overview, node('h2', '食材与用量'));
  const ingredients = node('ul');
  for (const item of recipe.ingredients) {
    const quantity = item.quantity?.trim();
    const line = node('li');
    line.append(node('span', quantity || '用量未知', quantity ? 'quantity' : 'quantity unknown'), ` · ${item.name}`);
    ingredients.append(line);
  }
  root.append(ingredients, node('h2', '制作步骤'));
  const steps = node('ol');
  for (const step of recipe.steps) steps.append(node('li', step.instruction));
  root.append(steps, node('h2', '营养原值（单位及每份口径未核实）'));
  root.append(node('p', Object.entries(recipe.nutrition).map(([key, value]) => `${key}: ${value ?? '未知'}`).join(' · ')));
  root.append(node('h2', `本站评价 · ${recipe.local_rating.count} 人评分 · 均分 ${recipe.local_rating.average?.toFixed(1) ?? '暂无'}`));
  const form = node('form');
  const rating = node('select'); rating.setAttribute('aria-label', '我的评分');
  for (let value = 5; value >= 1; value--) { const option = node('option', `${value} 分`); option.value = value; rating.append(option); }
  const body = node('textarea'); body.maxLength = 5000; body.placeholder = '分享你的制作体验（可选）'; body.setAttribute('aria-label', '评价内容');
  const submit = node('button', '保存 / 更新我的评价'); submit.className = 'primary';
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
  root.append(node('h2', '来源历史评论（最近20条，与本站评价分开）'));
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
    if (!favorites.length) $('#favorites').append(node('p', '还没有收藏，去发现喜欢的食谱吧。'));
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
      row.append(node('span', `${session.name} · 第 ${session.current_step} 步 · ${session.status}`));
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
  $('#cook-position').textContent = `第 ${cooking.current_step} / ${recipe.steps.length} 步 · ${cooking.status}`;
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
    updateAccount(); $('#auth-dialog').close(); $('#auth-form').reset(); notify('登录成功，可以继续收藏、评价或烹饪。');
  } catch (error) { $('#auth-error').textContent = error.message; }
};
$('#logout').onclick = async () => {
  try { await api('/auth/logout', {method: 'POST'}); user = null; updateAccount(); showSection('browse'); }
  catch (error) { notify(error.message); }
};
$('#admin').onclick = async () => {
  showSection('administration');
  try { $('#import-history').textContent = JSON.stringify(await api('/admin/imports'), null, 2); }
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
    const [categories, stats] = await Promise.all([api('/categories'), api('/stats')]);
    const select = $('[name=category_id]');
    for (const category of categories) { const option = node('option', category.name); option.value = category.id; select.append(option); }
    $('#stats').textContent = `${stats.recipes.toLocaleString()} 道食谱 · ${stats.source_reviews.toLocaleString()} 条来源评论 · ${stats.ingredients.toLocaleString()} 种食材名称`;
  } catch (error) { notify(error.message); }
  if (loadSequence === 0) await loadRecipes();
}
init();

