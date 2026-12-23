// "Show me the server" asks the page that hosts the machine to step aside.
if (parent !== window) {
  const reveal = document.getElementById('reveal');
  reveal.hidden = false;
  reveal.onclick = () => parent.postMessage('tabserver:reveal', location.origin);
  addEventListener('message', (e) => {
    if (e.source === parent && e.data === 'tabserver:revealed') reveal.hidden = true;
  });
  parent.postMessage('tabserver:hello', location.origin);
}
