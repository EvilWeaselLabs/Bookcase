'use strict';

// Reader themes; the look of each lives in css/themes.css under [data-theme="id"].
BC.Themes = (function () {
  const list = [
    { id: 'plain', name: 'Plain', words: [] },
    { id: 'neon', name: 'Neon Rain', words: ['cyberpunk', 'cyber', 'hacker', 'hackers', 'neuromancer', 'matrix', 'dystopia', 'dystopian', 'virtual reality', 'artificial intelligence'] },
    { id: 'void', name: 'Deep Space', words: ['science fiction', 'sci-fi', 'space', 'galaxy', 'galactic', 'starship', 'robot', 'robots', 'alien', 'aliens', 'space opera'] },
    { id: 'realm', name: 'Old Realm', words: ['fantasy', 'magic', 'dragon', 'dragons', 'wizard', 'wizards', 'elves', 'quest', 'sword', 'kingdom', 'hobbit', 'rings', 'myth', 'legend', 'legends'] },
    { id: 'gothic', name: 'Gothic', words: ['horror', 'vampire', 'vampires', 'ghost', 'ghosts', 'gothic', 'haunted', 'occult', 'dracula', 'frankenstein', 'supernatural'] },
    { id: 'noir', name: 'Noir', words: ['crime', 'mystery', 'detective', 'detectives', 'thriller', 'murder', 'noir', 'spy', 'espionage', 'police'] },
    { id: 'grove', name: 'Grove', words: ['nature', 'forest', 'forests', 'wilderness', 'adventure', 'travel', 'animals', 'gardening'] }
  ];

  // Picks a theme from the title and subject tags; Plain when nothing matches.
  function guess(meta) {
    const text = ' ' + [meta.title].concat(meta.subjects || []).join(' ').toLowerCase() + ' ';
    for (const t of list) {
      for (const w of t.words) {
        if (new RegExp('(^|[^a-z])' + w.replace(/[-]/g, '\\-') + '([^a-z]|$)').test(text)) return t.id;
      }
    }
    return 'plain';
  }

  return { list, guess };
})();
