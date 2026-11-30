// Paste into browser console to anonymize the dashboard for screenshots.
// Replaces repo names, usernames, and branch names. Keeps PR titles as-is.
{
  const repoMap = {};
  const userMap = {};
  let repoN = 0;
  let userN = 0;

  const anonRepo = name => {
    if (!repoMap[name]) repoMap[name] = 'project-' + (++repoN);
    return repoMap[name];
  };

  const anonUser = name => {
    if (!userMap[name]) userMap[name] = 'user-' + (++userN);
    return userMap[name];
  };

  // Two passes over .author: the first fills userMap, so a name that only shows
  // up later in the document still maps to the same alias everywhere.
  document.querySelectorAll('.author').forEach(el => {
    const name = el.textContent.replace(/^@/, '').trim();
    if (name) anonUser(name);
  });

  const repoOriginals = [];
  document.querySelectorAll('.repo-col').forEach(el => {
    if (el.tagName === 'TH') return;
    const name = el.textContent.trim();
    if (name) {
      repoOriginals.push(name);
      el.textContent = anonRepo(name);
    }
  });

  document.querySelectorAll('.author').forEach(el => {
    const name = el.textContent.replace(/^@/, '').trim();
    el.textContent = '@' + anonUser(name);
  });

  document.querySelectorAll('.branch-name').forEach(el => {
    el.textContent = anonUser('dev') + '/feature-' + Math.floor(Math.random() * 900 + 100);
  });

  const anonymizeText = text => {
    text = text.replace(/@[\w-]+/g, mention => '@' + anonUser(mention.slice(1)));
    for (const name of repoOriginals) {
      text = text.split(name).join(repoMap[name]);
    }
    return text;
  };

  document.querySelectorAll('.status-text').forEach(el => {
    el.textContent = anonymizeText(el.textContent);
  });

  document.querySelectorAll('.title-col a').forEach(el => { el.href = '#'; });

  document.querySelectorAll('.ai-log, .prompt-tooltip').forEach(el => { el.textContent = ''; });
  document.querySelectorAll('.copy-prompt').forEach(el => { el.style.display = 'none'; });

  document.querySelectorAll('tbody').forEach(tbody => {
    const rows = tbody.querySelectorAll('tr');
    for (let i = 3; i < rows.length; i++) rows[i].remove();
  });

  // The "(N)" in each section heading has to match the rows left after trimming.
  document.querySelectorAll('h2').forEach(heading => {
    let table = heading.nextElementSibling;
    while (table && table.tagName !== 'TABLE') table = table.nextElementSibling;
    if (table) {
      const count = table.querySelectorAll('tbody tr').length;
      heading.textContent = heading.textContent.replace(/\(\d+\)/, '(' + count + ')');
    }
  });

  document.title = 'GitHub AI Dashboard - Demo';
  const h1 = document.querySelector('h1');
  if (h1) h1.childNodes[0].textContent = 'GitHub AI Dashboard - Demo ';

  console.log('Anonymized. Repos:', repoMap, 'Users:', userMap);
}
