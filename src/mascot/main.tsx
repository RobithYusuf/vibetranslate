import { createRoot } from 'react-dom/client';
import Mascot from './Mascot';
import './mascot.css';

// A page of its own (mascot.html), without the rest of the app: it is open for as long as the bird is on the screen.
document.addEventListener('contextmenu', (e) => e.preventDefault());
createRoot(document.getElementById('root')!).render(<Mascot />);
