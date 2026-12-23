import './presentation/styles.css';
import { mountApp } from './presentation/app';

const root = document.getElementById('app');

if (root) {
  mountApp(root, { autoTour: true });
}
