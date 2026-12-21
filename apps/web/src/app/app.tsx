import { useEffect, useState } from 'react';
import { AdminView } from './admin-view';
import { ShowView } from './show-view';
import { useQuiz } from './use-quiz';

const NARROW = '(max-width: 800px)';

export function App() {
  const quiz = useQuiz();
  const [view, setView] = useState<'admin' | 'show'>(() =>
    window.matchMedia(NARROW).matches ? 'show' : 'admin',
  );

  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const update = () => {
      if (query.matches) setView('show');
    };
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return view === 'show' ? (
    <ShowView quiz={quiz} onAdmin={() => setView('admin')} />
  ) : (
    <AdminView quiz={quiz} onShow={() => setView('show')} />
  );
}

export default App;
