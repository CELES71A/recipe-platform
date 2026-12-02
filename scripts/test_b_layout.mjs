/**
 * Check three viewport sizes, category artwork and photo fallbacks using Chrome and the full local dataset.
 * node scripts/test_b_layout.mjs --base http://127.0.0.1:8766 --output-dir data/b4-rerun
 */
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {withChrome} from '../tests/ui/chrome-cdp.mjs';

const {values} = parseArgs({options:{
  base:{type:'string', default:'http://127.0.0.1:8000'}, 'output-dir':{type:'string',default:'docs/member_b'},
}});
const site = new URL(values.base);
assert(['127.0.0.1','localhost','[::1]'].includes(site.hostname), 'Use a local server');
const output = values['output-dir'];
const shots = 'b4_screenshots';
const dessert = 'Low-Fat Berry Blue Frozen Dessert';
const viewports = [[1440,900,'desktop'], [390,844,'mobile'], [320,844,'narrow']];
const report = {base:site.href, recipe:38, query:{q:'berry',category_id:1,min_rating:4.5}, views:[], edgeCases:[]};

function installProbe() {
  const $ = s => document.querySelector(s);
  const visible = e => e?.checkVisibility() === true;
  const rect = e => {
    const {x,y,width,height} = e.getBoundingClientRect();
    return {x,y,width,height,right:x+width,bottom:y+height};
  };
  function click(element) {
    if (typeof element === 'string') element = $(element);
    if (!visible(element) || element.disabled) throw new Error('Cannot click ' + (element?.id || element));
    element.click();
  }
  function set(key, value) {
    const input = $('#search-form').elements[key];
    input.value = value;
    input.dispatchEvent(new Event('input', {bubbles:true}));
    input.dispatchEvent(new Event('change', {bubbles:true}));
  }
  function search(name) {
    for (const key of ['category_id','min_rating','max_minutes']) set(key,'');
    set('q',name);
    $('#search-form').requestSubmit();
  }
  function card(name) {
    return [...document.querySelectorAll('#recipes .card')].find(card => card.querySelector('h3').textContent === name);
  }
  function open(card) {
    card.scrollIntoView({block:'center',behavior:'instant'});
    card.focus({preventScroll:true});
    window.triggerB4 = {card,y:scrollY};
    click(card);
  }
  function ingredientRows() {
    return [...document.querySelectorAll('.ingredient-list > li')].map(row => {
      const name = row.querySelector('.ingredient-name');
      const amount = name.nextElementSibling;
      const dash = amount.querySelector('[aria-hidden="true"]');
      const displayed = document.createRange();
      displayed.selectNodeContents(dash || amount);
      const bounds = displayed.getBoundingClientRect();
      return {name:name.textContent, amount:(dash || amount).textContent,
        unknown:amount.classList.contains('unknown'), nameRight:rect(name).right,
        amountLeft:bounds.left, amountRight:bounds.right};
    });
  }
  function layout() {
    const dialog = $('#detail-dialog'), close = $('#close-detail');
    return {width:innerWidth, contentWidth:document.documentElement.clientWidth, docWidth:document.documentElement.scrollWidth, pageScroll:scrollY,
      searchSubmit:rect($('#search-form button[type=submit]')), pager:rect($('#search-pager')),
      buttons:['#previous','#page-label','#next'].map(s => rect($(s))),
      dialog:dialog.open ? rect(dialog) : null, close:dialog.open ? rect(close) : null,
      horizontalDetailOverflow:dialog.open ? $('#detail-body').scrollWidth - $('#detail-body').clientWidth : 0};
  }
  async function readIllustration(container) {
    const cover = container.querySelector('.recipe-illustration');
    const image = cover.querySelector('img');
    cover.scrollIntoView({block:'nearest',behavior:'instant'});
    await image.decode();
    return {category:cover.dataset.cover, url:image.currentSrc, pixels:image.naturalWidth,
      label:cover.textContent.trim(), height:rect(cover).height};
  }
  window.b4 = {$,visible,rect,click,set,search,card,open,layout,readIllustration,ingredientRows};
}

await mkdir(join(output,shots), {recursive:true});
await withChrome(async c => {
  const run = expr => c.evaluate(expr);
  const key = async (name, code) => {
    for (const type of ['keyDown','keyUp']) await c.call('Input.dispatchKeyEvent', {
      type, key:name, code:name, windowsVirtualKeyCode:code, text:name === 'Enter' && type === 'keyDown' ? '\r':'',
    });
  };
  async function until(test, message) {
    for (let i = 0; i < 220; i++) {
      if (await run(test)) return;
      await delay(75);
    }
    throw new Error(message + ' | ' + test);
  }
  const ready = () => until("b4.$('#recipes').getAttribute('aria-busy') === 'false' && b4.$('#recipes h3')", 'Recipe listing did not load');
  const detailReady = title => until("b4.$('#detail-dialog').open && b4.$('#detail-title').textContent === " + JSON.stringify(title) +
    " && b4.$('#detail-body').getAttribute('aria-busy') === 'false' && b4.$('#detail-body ol li')", 'Detail did not load');
  async function capture(label, key, view) {
    if (label === 'narrow') return;
    await run('document.fonts.ready.then(() => true)');
    // Slow image hosts should not block screenshots.
    await run(`(async () => {
      const inView = [...document.images].filter(img => {
        const r = img.getBoundingClientRect(); return r.height && r.top < innerHeight && r.bottom > 0;
      });
      await Promise.race([Promise.allSettled(inView.map(img=>img.decode())), new Promise(r=>setTimeout(r,3000))]);
      return true;
    })()`);
    const path = shots + '/' + label + '-' + key + '.png';
    const png = await c.call('Page.captureScreenshot', {format:'png', fromSurface:true, captureBeyondViewport:false});
    await writeFile(join(output,path),Buffer.from(png.data, 'base64'));
    view.screenshots.push(path);
  }
  async function closeAndRestore(withEscape = false) {
    if (withEscape) await key('Escape',27);
    else await run("b4.click('#close-detail')");
    await until("!b4.$('#detail-dialog').open && document.activeElement === triggerB4.card", 'Focus did not return to the originating card');
    const drift = await run("Math.abs(scrollY - triggerB4.y)");
    assert(drift <= 2, 'Background scroll drift on close: ' + drift);
    return drift;
  }
  async function checkIllustration(container, category, detail) {
    await until(container + "?.querySelector('.recipe-illustration:not(:has(.loading-photo)) img')", 'Missing illustrated cover: ' + category);
    const image = await run('b4.readIllustration(' + container + ')');
    assert.equal(image.category,category);
    assert.equal(new URL(image.url).origin,site.origin);
    assert(image.pixels > 0 && image.height > 0, 'Local artwork did not render');
    assert.equal(image.label,detail ? '分类插画' : '');
    return image;
  }
  async function checkMissingPhoto(name, category) {
    const title = JSON.stringify(name);
    const card = 'b4.card(' + title + ')';
    await run('b4.search(' + title + ')');
    await ready();
    const listArt = await checkIllustration(card, category, false);
    await run('b4.open(' + card + ')');
    await detailReady(name);
    const detailArt = await checkIllustration("b4.$('.detail-overview')", category, true);
    assert.equal(detailArt.url,listArt.url);
    return detailArt;
  }
  report.browser = (await c.call('Browser.getVersion')).product;
  for (const [width,height,label] of viewports) {
    const view = {width,height,screenshots:[]};
    await c.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width < 600});
    await c.call('Page.navigate',{url:site.href});
    await until("document.querySelector('[name=category_id]')?.options.length > 1", 'Recipe filters did not load');
    await run('(' + installProbe.toString() + ')()');
    await ready();
    assert.equal(await run("b4.$('#result-count').textContent"), '全部食谱');
    assert.equal(await run("b4.$('#page-label').textContent"), '第 1 页 / 共 21,772 页');
    assert.equal(await run("document.querySelectorAll('#search-pager :is(input,button)').length"), 2);
    const cardFacts = await run(`[...document.querySelectorAll('#recipes .card')].map(card => {
      const title = card.querySelector('h3'), facts = card.querySelector('.card-facts');
      return {title:title.textContent, labels:[...facts.querySelectorAll('dt')].map(dt=>dt.textContent),
        duration:facts.querySelector('.card-duration dd').textContent, rating:facts.querySelector('.card-rating dd').textContent,
        titleBottom:b4.rect(title).bottom, factsTop:b4.rect(facts).y, cardTop:b4.rect(card).y};
    })`);
    for (const facts of cardFacts) {
      assert.deepEqual(facts.labels,['总时长','来源评分']);
      assert(facts.titleBottom <= facts.factsTop + 1, 'Card facts overlap the title: ' + facts.title);
    }
    const firstRow = cardFacts.filter(card => Math.abs(card.cardTop - cardFacts[0].cardTop) < 1);
    if (width >= 600) {
      assert(firstRow.length > 1);
      assert(firstRow.every(card => Math.abs(card.factsTop - firstRow[0].factsTop) <= 1), 'Adjacent card facts misaligned');
    }
    assert.equal(cardFacts.find(card => card.title === dessert).duration,'24 小时 45 分钟');
    assert.equal(cardFacts.find(card => card.title === dessert).rating,'4.5 / 5');
    assert.equal(cardFacts.find(card => card.title === 'Best Lemonade').duration,'35 分钟');
    assert.equal(cardFacts.find(card => card.title === 'Brownie Heart Cake').rating,'暂无评分');
    if (width < 600) {
      assert.equal(await run("b4.$('#filter-toggle').getAttribute('aria-expanded')"), 'false');
      await run("b4.click('#filter-toggle')");
    }
    assert(await run("b4.visible(b4.$('#search-options'))"));
    const categoryNames = await run("[...b4.$('[name=category_id]').options].map(option => option.text)");
    for (const duration of ['< 15 Mins', '< 30 Mins', '< 60 Mins', '< 4 Hours']) {
      assert(!categoryNames.includes(duration), 'Duration listed in category filter: ' + duration);
    }
    assert(await run("!!b4.$('[name=max_minutes] option[value=\"240\"]')"));
    await run("b4.set('q','berry'); b4.set('category_id','1'); b4.set('min_rating','4.5'); scrollTo({top:0,behavior:'instant'})");
    assert.equal(await run("b4.$('[name=category_id]').selectedOptions[0].textContent"),'Frozen Desserts');
    view.home = await run('b4.layout()');
    assert(view.home.docWidth <= view.home.contentWidth + 1, 'Home horizontal overflow');
    assert(view.home.searchSubmit.y >= 0 && view.home.searchSubmit.bottom <= height);
    assert(await run(`(() => {
      const e=b4.$('#search-form button[type=submit]'), r=b4.rect(e);
      return !e.disabled && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })()`),'Search button is obstructed in the first viewport');
    await capture(label,'home',view);
    if (width < 600) {
      await run("b4.click('#filter-toggle')");
      assert.equal(await run("b4.$('#filter-toggle').getAttribute('aria-expanded')"), 'false');
      assert(await run("b4.visible(b4.$('#search-form button[type=submit], #search-form button.primary'))"));
    }
    await run("b4.$('[name=q]').focus()");
    await key('Enter',13);
    await until("b4.$('#result-count').textContent.includes('26') && b4.$('#recipes').getAttribute('aria-busy') === 'false'", 'Search with panel closed / Enter');
    assert.equal(await run("b4.$('#page-label').textContent"), '第 1 页 / 共 2 页');
    await run("b4.click('#next')");
    await until("b4.$('#page-label').textContent === '第 2 页 / 共 2 页' && document.querySelectorAll('#recipes .card').length === 2", 'Expected last two filtered results');
    await run("b4.$('#search-pager').scrollIntoView({block:'end',behavior:'instant'})");
    assert(await run("b4.$('#next').disabled && !b4.$('#previous').disabled"));
    view.results = await run('b4.layout()');
    assert(view.results.docWidth <= view.results.contentWidth + 1, 'Results horizontal overflow');
    assert(view.results.pager.x >= 0 && view.results.pager.right <= width + 1);
    // A text range gives one rectangle per line, independent of button padding.
    assert(await run(`[...document.querySelectorAll('#search-pager button, #page-label')].every(e => {
      const range = document.createRange(); range.selectNodeContents(e); return range.getClientRects().length === 1;
    })`), 'Pager text wraps at ' + width);
    assert(await run(`[...document.querySelectorAll('#search-pager button')].every(e => {
      const r = b4.rect(e); return r.x >= 0 && r.right <= innerWidth && r.height >= 44;
    })`), 'Pagination controls overflow or have small touch targets at ' + width);
    await capture(label,'results',view);
    await run("b4.click('#previous')");
    await until("b4.$('#page-label').textContent === '第 1 页 / 共 2 页' && !!b4.card(" + JSON.stringify(dessert) + ")", 'First result page');
    await run('b4.open(b4.card(' + JSON.stringify(dessert) + '))');
    await detailReady(dessert);
    const known = await run('b4.ingredientRows()');
    assert.deepEqual(known.map(({name,amount})=>[name,amount]),[
      ['blueberries','4'],['granulated sugar','1/4'],['vanilla yogurt','1'],['lemon juice','1'],
    ]);
    assert(known.every(row => !row.unknown && row.nameRight <= row.amountLeft), 'Ingredient and amount columns overlap');
    assert(known.every(row => Math.abs(row.amountRight - known[0].amountRight) <= 1), 'Ingredient amounts are not right-aligned');
    const actions = await run(`[...b4.$('.detail-intro .actions').querySelectorAll('button')].map(button=>{
      const style = getComputedStyle(button);
      return {text:button.textContent, fill:style.backgroundColor, border:style.borderTopColor, line:style.borderTopStyle};
    })`);
    assert.deepEqual(actions.map(a=>a.text),['开始烹饪','收藏']);
    assert.equal(actions[0].fill,await run("getComputedStyle(b4.$('#search-form .primary')).backgroundColor"));
    assert.notEqual(actions[0].fill, actions[1].fill);
    assert.notEqual(actions[1].border, actions[1].fill);
    assert.equal(actions[1].line,'solid');
    const nutrition = await run(`(() => {
      const panel = b4.$('#detail-content details.nutrition');
      return {open:panel.open, label:panel.querySelector('summary').textContent,
        first:panel.querySelector('dt').textContent, amount:panel.querySelector('dd').textContent,
        template:!!b4.$('.detail-description')};
    })()`);
    assert.deepEqual(nutrition,{open:false,label:'营养信息',first:'热量',amount:'170.9',template:false});
    view.detail = await run('b4.layout()');
    assert(view.detail.dialog.x >= 0 && view.detail.dialog.right <= width + 1);
    assert(view.detail.horizontalDetailOverflow <= 1);
    await capture(label,'detail',view);
    for (const selector of ['button.primary', 'button.favorite-action']) {
      await run("b4.click('.detail-intro .actions " + selector + "')");
      assert(await run("b4.$('#auth-dialog').open"), 'Detail action should ask the guest to sign in');
      await run("b4.click('#close-auth')");
    }
    const scroll = await run("b4.$('#detail-body').scrollTop = 550; b4.$('#detail-body').scrollTop");
    assert(scroll > 100, 'Detail body cannot scroll');
    const {x,y,right,bottom} = (await run('b4.layout()')).close;
    assert(x >= 0 && right <= width && y >= 0 && bottom <= height, 'Close button scrolled out of the viewport');
    const focus = await run("document.activeElement.id");
    await key('Tab',9);
    const focusStyle = await run(`(() => {const e=document.activeElement,s=getComputedStyle(e);
      return {withinDialog:!!e.closest('#detail-dialog'), visible:e.matches(':focus-visible'), outline:s.outlineStyle,width:s.outlineWidth};
    })()`);
    assert(focusStyle.withinDialog && focusStyle.visible && focusStyle.outline !== 'none');
    view.keyboard = {onOpen:focus, ...focusStyle};
    view.closeAfterScroll = {bodyScroll:scroll, returnedScrollDifference:await closeAndRestore()};
    view.pieArt = await checkMissingPhoto('Best Blackbottom Pie', 'pie');
    await capture(label,'illustrated-detail',view);
    await closeAndRestore();
    report.views.push(view);
  }
  for (const [name,category] of [['Chai Tea','drink'], ['Cabbage and Sausage Soup','table']]) {
    const image = await checkMissingPhoto(name,category);
    await closeAndRestore();
    report.edgeCases.push({name,test:'missing photo uses the same local artwork in both views',category:image.category});
  }

  // Supply a valid photo for #38 entirely within this test tab, independent of its external CDN.
  await run(`(() => {
    const fetchOriginal = window.fetch;
    b4.restoreFetch = () => { window.fetch = fetchOriginal; };
    b4.testPhoto = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    window.fetch = async (...args) => {
      const response = await fetchOriginal(...args);
      const path = new URL(response.url).pathname;
      if (!response.ok || !['/api/v1/recipes','/api/v1/recipes/38'].includes(path)) return response;
      const data = await response.json();
      const recipe = data.items ? data.items.find(r => r.id === 38) : data;
      if (recipe?.image_url) recipe.image_url = b4.testPhoto;
      return Response.json(data);
    };
  })()`);
  await run('b4.search(' + JSON.stringify(dessert) + ')');
  await ready();
  await until('b4.card(' + JSON.stringify(dessert) + ')?.querySelector(":scope > img")?.src === b4.testPhoto',
    'Successful photo did not take precedence on the card');
  await run('b4.card(' + JSON.stringify(dessert) + ').querySelector("img").decode()');
  await run('b4.open(b4.card(' + JSON.stringify(dessert) + '))');
  await detailReady(dessert);
  await until("b4.$('.detail-overview > img')?.src === b4.testPhoto", 'Successful detail photo did not replace the illustration');
  await run("b4.$('.detail-overview > img').decode()");
  const photoHeight = await run("b4.rect(b4.$('.detail-overview > img')).height");
  assert(report.views.at(-1).pieArt.height < photoHeight, 'Mobile illustration should be shorter than a photo');
  await closeAndRestore();
  await run('b4.restoreFetch()');
  report.edgeCases.push({id:38,test:'valid photo takes precedence; mobile art stays compact',photoHeight});

  await c.call('Network.enable');
  await c.call('Network.setCacheDisabled',{cacheDisabled:true});
  await c.call('Network.setBlockedURLs',{urls:['*img.sndimg.com/*']});
  await run("b4.search('Biryani')");
  await ready();
  await until("!!b4.card('Biryani')", 'Missing Biryani');
  await run("b4.card('Biryani').scrollIntoView({block:'center',behavior:'instant'})");
  const brokenCard = await checkIllustration("b4.card('Biryani')",'skillet',false);
  await c.call('Network.setBlockedURLs',{urls:['*img.sndimg.com/*',site.origin + '/api/v1/recipes/39']});
  await run("b4.open(b4.card('Biryani'))");
  await until("b4.visible(b4.$('#detail-retry'))", 'Detail failed but retry action is missing');
  await c.call('Network.setBlockedURLs',{urls:['*img.sndimg.com/*']});
  await run("b4.click('#detail-retry')");
  await detailReady('Biryani');
  const brokenDetail = await checkIllustration("b4.$('.detail-overview')",'skillet',true);
  assert.equal(brokenDetail.url,brokenCard.url);
  const missingRows = await run('b4.ingredientRows()');
  const unknown = missingRows.filter(row => row.unknown && row.amount === '—').length;
  assert.equal(unknown,25);
  assert(missingRows.every(row => row.nameRight <= row.amountLeft && Math.abs(row.amountRight - missingRows[0].amountRight) <= 1));
  await closeAndRestore();
  report.edgeCases.push({id:39,test:'detail retry, failed image, missing quantities',unknown});
  await run("b4.click('#ingredient-nav')");
  const optionsReady = () => until("b4.$('#ingredient-options').getAttribute('aria-busy') === 'false'",'Ingredient options did not finish loading');
  const names = ['blueberries','granulated sugar','vanilla yogurt','lemon juice'];
  for (const name of names) {
    await run("b4.$('#ingredient-query').value=" + JSON.stringify(name) + "; b4.$('#ingredient-form').requestSubmit()");
    const option = "[...document.querySelectorAll('#ingredient-options label')].find(e => e.textContent === " + JSON.stringify(name) + ')';
    await optionsReady();
    while (!await run(option) && await run("!b4.$('#ingredient-next').disabled")) {
      await run("b4.click('#ingredient-next')");
      await optionsReady();
    }
    await run(option + ".querySelector('input').click()");
  }
  await run("b4.click('#ingredient-match-submit')");
  const match = 'b4.$(\'#ingredient-matches [data-recipe-id="38"] .ingredient-detail\')';
  await until(match,'Missing #38 in the four-ingredient search');
  await run('b4.open(' + match + ')');
  await detailReady(dessert);
  const matchArt = await checkIllustration("b4.$('.detail-overview')",'pie',true);
  const drift = await closeAndRestore(true);
  assert.equal(await run("b4.$('#ingredient-selected-count').textContent"),String(names.length));
  report.edgeCases.push({id:38,test:'ingredient entry shows category art on photo failure and restores focus, scroll and selection on Escape',
    category:matchArt.category,returnedScrollDifference:drift});
  report.finishedAt = new Date().toISOString();
  await writeFile(join(output,'b4_browser.json'), JSON.stringify(report,null,2) + '\n');
  console.log('Passed. Viewport screenshots and b4_browser.json written under ' + output);
});
