import './ui/m3e';
import './ui/icons';
import './styles/main.css';
import './styles/components.css';
import './styles/effects.css';
import './ui/elements/sc-app-shell';

document.documentElement.classList.add('js');

// Safety fallback so the shell can never stay hidden if startup throws unexpectedly.
setTimeout(() => {
  document.documentElement.classList.add('app-ready');
}, 1500);
