import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { Shell } from './components/Shell';
import { DataPage } from './pages/DataPage';
import { MapPage } from './pages/MapPage';
import { ModelPage } from './pages/ModelPage';
import { OutliersPage } from './pages/OutliersPage';
import './styles.css';

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      // One route for the map, so opening a record never rebuilds the map; MapPage reads /p/:id itself.
      { path: '/', element: <MapPage />, children: [{ path: 'p/:id', element: null }] },
      { path: '/outliers', element: <OutliersPage /> },
      { path: '/model', element: <ModelPage /> },
      { path: '/data', element: <DataPage /> },
      { path: '*', element: <p className="p-8">That page does not exist. Go back to the <a className="underline" href="/">map</a>.</p> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
