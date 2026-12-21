import { useState } from 'react';
import { AdminView } from './admin-view';
import { ShowView } from './show-view';
import { useQuiz } from './use-quiz';

export function App() {
  const quiz = useQuiz();
  const [view, setView] = useState<'admin' | 'show'>(() =>
    window.matchMedia('(max-width: 800px)').matches ? 'show' : 'admin',
  );

  return view === 'show' ? (
    <ShowView quiz={quiz} onAdmin={() => setView('admin')} />
  ) : (
    <AdminView quiz={quiz} onShow={() => setView('show')} />
  );
}

export default App;
