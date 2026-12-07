// Plan native library folders without mutating the library. Spotify requires
// a distinct playlist in each classification; one rootlist URI cannot be repeated.
(function(root) {
  'use strict';
 if (root.SpotifyClassicalFiling && typeof module === "undefined") return;
  const LABELS = {composer:'作曲家', conductor:'指挥家', ensemble:'乐团', genre:'体裁'};
  const normalized = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const withoutTranslation = value => String(value || '').replace(/[（(][^）)]*[）)]/g, '').trim();
  const children = node => (node?.items || []).filter(child => child.type === 'folder');
  function findFolder(node, uri) {
    if (node?.uri === uri) return node;
    for (const child of children(node)) { const found = findFolder(child, uri); if (found) return found; }
    return null;
  }
  function unique(matches, label) {
    if (matches.length > 1) throw Error(`找到多个「${label}」文件夹，请先整理同名目录`);
    return matches[0];
  }
  function categoryRole(name) {
    const compact = normalized(name).replace(/ /g, '');
    return Object.keys(LABELS).find(role => compact === '古典乐' + LABELS[role]);
  }
  function inspect(tree) {
    const roots = {};
    for (const role of Object.keys(LABELS)) {
      const existing = unique(children(tree).filter(n => categoryRole(n.name) === role), '古典乐 - ' + LABELS[role]);
      roots[role] = {uri:existing?.uri || '', name:existing?.name || '古典乐 - ' + LABELS[role], action:existing ? 'reuse' : 'create'};
    }
    const genres = [];
    function visit(node, ancestors, depth) {
      for (const child of children(node)) {
        const trail = [...ancestors, child.name];
        genres.push({uri:child.uri, name:child.name, path:trail.join(' › '), depth});
        visit(child, trail, depth + 1);
      }
    }
    if (roots.genre.uri) visit(findFolder(tree, roots.genre.uri), [], 0);
    return {roots, genres};
  }
  function personMatches(expected, actual, aliases = {}) {
    const clean = s => normalized(s).replace(/^(sir|dame) /, '');
    return [expected, ...(aliases[expected] || [])].some(name => clean(name) === clean(actual));
  }
  function contributors(apple, tracks, aliases = {}) {
    const conductors = [], ensembles = [];
    for (const p of apple.performers || []) {
      if (!tracks.length || !tracks.every(t => (t.artists || []).some(a => personMatches(p.name, a, aliases)))) continue;
      if (/\bconductor\b/i.test(p.role)) conductors.push(p.name);
      else if (/\b(orchestra|ensemble|choir|chorus|quartet|quartett|quintet|sextet|trio)\b/i.test(p.role)) ensembles.push(p.name);
    }
    return {conductors:[...new Set(conductors)], ensembles:[...new Set(ensembles)]};
  }
  function findSegment(parent, segment) {
    if (!parent) return null;
    if(segment.uri){const known=children(parent).find(n=>n.uri===segment.uri);if(known)return known;}
    return unique(children(parent).filter(n => n.uri === segment.uri || (segment.role
      ? categoryRole(n.name) === segment.role
      : segment.aliases.some(a => normalized(a) === normalized(n.name) || normalized(withoutTranslation(a)) === normalized(withoutTranslation(n.name))))), segment.name);
  }
  function makeSegment(parent, name, extra = {}) {
    const segment = {name, aliases:[name, withoutTranslation(name)], ...extra};
    const found = findSegment(parent, segment);
    return {...segment, name:found?.name || name, uri:found?.uri || '', action:found ? 'reuse' : 'create'};
  }
  const nameMemory = () => root.SpotifyClassicalTranslationNames || (typeof require === 'function' ? require('./translation-names.js') : null);
  const hasChinese = value => /\p{Script=Han}/u.test(value || '');
  function artistLabel(name, translation) {
    return hasChinese(name) || !hasChinese(translation) ? name : `${name}(${translation})`;
  }
  function artistSegment(parent, name, names) {
    const memory = nameMemory(), translation = memory?.artistTranslation(names, name) || '';
    const label = artistLabel(name, translation);
    const segment = makeSegment(parent, label, {artistSource:name, artistTranslation:translation,
      aliases:[label, name, translation, ...(memory?.variants(name, names.aliases) || [])].filter(Boolean)});
    const desired = artistLabel(segment.name, translation);
    return {...segment, name:desired, ...(desired !== segment.name ? {renameFrom:segment.name} : {})};
  }
  function artistRenames(tree, names, roles = ['conductor', 'ensemble']) {
    const library = inspect(tree), memory = nameMemory(), changes = [];
    for (const role of roles) for (const folder of children(findFolder(tree, library.roots[role].uri))) {
      const translation = memory?.artistTranslation(names, folder.name) || '';
      const to = artistLabel(folder.name, translation);
      if (to !== folder.name) changes.push({uri:folder.uri, from:folder.name, to, role});
    }
    return changes;
  }
  function pathTo(node, uri, chain = []) {
    if (!node) return null;
    if (node.uri === uri) return [...chain, node];
    for (const child of children(node)) { const found = pathTo(child, uri, [...chain, node]); if (found) return found; }
    return null;
  }
  function plan(tree, item, options = {}, names = {}) {
    if (!item.composer) throw Error('缺少作品的作曲家信息，无法自动归档');
    const library = inspect(tree), plans = [];
    const workName = item.folderName;
    function byPerson(role, name) {
      const category = makeSegment(tree, library.roots[role].name, {role});
      const categoryNode = findFolder(tree, category.uri);
      const person = artistSegment(categoryNode, name, names);
      const work = makeSegment(findFolder(tree, person.uri), role === 'composer' ? workName : `${item.composer} — ${workName}`);
      plans.push({key:`${role}:${normalized(name)}`, role, label:LABELS[role], segments:[category, person, work]});
    }
    byPerson('composer', item.composer);
    for (const name of item.conductors || []) byPerson('conductor', name);
    for (const name of item.ensembles || []) byPerson('ensemble', name);
    const newGenre = String(options.newGenreName || '').trim();
    if (newGenre.length > 100 || /[\r\n/\\]/.test(newGenre)) throw Error('新体裁名称最多 100 字符，不能包含换行或斜杠');
    if (options.genreUri || newGenre) {
      const category = makeSegment(tree, library.roots.genre.name, {role:'genre'});
      const categoryNode = findFolder(tree, category.uri);
      const segments = [category];
      let parent = categoryNode;
      if (options.genreUri) {
        const chain = pathTo(categoryNode, options.genreUri);
        if (!chain || chain.length < 2) throw Error('所选体裁不在「古典乐 - 体裁」目录内');
        for (const node of chain.slice(1)) segments.push(makeSegment(parent, node.name, {uri:node.uri})), parent = node;
      }
      if (newGenre) { const segment = makeSegment(parent, newGenre); segments.push(segment); parent = findFolder(tree, segment.uri); }
      segments.push(makeSegment(parent, `${item.composer} — ${workName}`));
      plans.push({key:'genre', role:'genre', label:LABELS.genre, segments});
    }
    return plans;
  }
  async function ensurePath(adapter, placement, save, check, names) {
    let parent = await adapter.root();
    for (const segment of placement.segments) {
      check();
      if (names && segment.artistSource) {
        segment.artistTranslation = nameMemory()?.artistTranslation(names, segment.artistSource) || segment.artistTranslation;
        segment.name = artistLabel(segment.name, segment.artistTranslation);
      }
      let folder = findSegment(parent, segment);
      if (!folder) {
        if (segment.pending) throw Error(`上次创建「${segment.name}」的结果未确认，已停止以避免重复`);
        segment.pending = true; save();
        const result = await adapter.createFolder(segment.name, parent.uri);
        if (!result?.uri) throw Error('创建文件夹未返回地址');
        segment.uri = result.uri; save();
        parent = findFolder(await adapter.root(), parent.uri);
        folder = findSegment(parent, segment);
        if (!folder) throw Error('新文件夹尚未出现在目录，请稍后继续');
      }
      segment.uri = folder.uri;
      const wanted = artistLabel(folder.name, segment.artistTranslation);
      if (wanted !== folder.name) {
        check();
        if (segment.pendingRename) throw Error(`上次改名「${wanted}」的结果未确认，请稍后继续`);
        segment.pendingRename = {uri:folder.uri, from:folder.name, to:wanted}; await save();
        let error;
        try { await adapter.renameFolder(folder.uri, wanted); } catch (e) {
          if (e.paused) { segment.pendingRename = null; await save(); throw e; }
          error = e;
        }
        const confirmed = findFolder(await adapter.root(), folder.uri);
        if (confirmed?.name !== wanted) {
          throw error || Error(`文件夹改名尚未确认：${wanted}`);
        }
        folder = confirmed;
      }
      segment.name = folder.name; segment.pendingRename = null; segment.pending = false; save(); parent = folder;
    }
    placement.folderUri = parent.uri; save(); return parent;
  }
  const api = {LABELS, inspect, contributors, plan, findFolder, findSegment, ensurePath, artistRenames};
  root.SpotifyClassicalFiling = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
