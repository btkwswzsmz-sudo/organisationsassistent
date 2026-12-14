import { useQuery } from '@tanstack/react-query';
import { api, type Task } from '../api';
import { useApp } from '../context';
import { TaskItem } from '../components/TaskItem';

export function WaitingPage() {
  const { scopeParam } = useApp();
  const q = useQuery({ queryKey: ['tasks', 'warteliste', scopeParam], queryFn: () => api<Task[]>(`/api/tasks?view=warteliste&${scopeParam}`) });
  return (
    <>
      <h1>Warteliste</h1>
      <p className="muted">Offene Rückfragen bei Dritten und Aufgaben, die auf eine Rückmeldung warten.</p>
      {q.data?.length === 0 && <p className="empty">Du wartest gerade auf nichts.</p>}
      <ul className="list">{q.data?.map((t) => <TaskItem key={t.id} task={t} />)}</ul>
    </>
  );
}
