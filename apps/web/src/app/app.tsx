import { AdminView } from './admin-view';
import { goBack, navigate, useRoute } from './route';
import { ShowView } from './show-view';
import { useQuiz } from './use-quiz';

export function App() {
  const quiz = useQuiz();
  const { view } = useRoute();

  return view === 'show' ? (
    <ShowView quiz={quiz} onAdmin={() => goBack({ view: 'admin', drawer: false }, 'push')} />
  ) : (
    <AdminView quiz={quiz} onShow={() => navigate({ view: 'show' }, 'push')} />
  );
}

export default App;
