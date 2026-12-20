import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Job, JobStatus } from '../types'

const COLUMNS: { status: JobStatus; label: string }[] = [
  { status: 'sourced', label: 'Sourced' },
  { status: 'tailoring', label: 'Tailoring' },
  { status: 'reviewing', label: 'Reviewing' },
  { status: 'ready', label: 'Ready' },
  { status: 'applied', label: 'Applied' },
  { status: 'interviewing', label: 'Interviewing' }
]

/**
 * Which jobs a column shows. Follow-up is where a screen lands (the response
 * kind → status mapping in `recordJobResponse`), and it is still an applied
 * job waiting on the employer - so the Applied column owns it rather than a
 * seventh column existing for one status. Any other column stays exact.
 */
function jobsInColumn(jobs: Job[], status: JobStatus): Job[] {
  return jobs.filter(
    (j) => j.status === status || (status === 'applied' && j.status === 'follow_up')
  )
}

export default function PipelinePage() {
  const [jobs, setJobs] = useState<Job[]>([])

  const load = () => { api.listJobs().then(setJobs) }

  useEffect(() => {
    load()
  }, [])

  // Sidebar refresh button
  useEffect(() => {
    const onRefresh = () => { load() }
    window.addEventListener('app:refresh', onRefresh)
    return () => window.removeEventListener('app:refresh', onRefresh)
  }, [])

  async function moveJob(jobId: number, status: JobStatus) {
    const updated = await api.updateJob(jobId, { status })
    setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)))
  }

  return (
    <div className="page">
      <div className="page-header">
        <h1>Pipeline</h1>
        <p>Track jobs through each stage of your search</p>
      </div>

      <div className="pipeline">
        {COLUMNS.map((col) => {
          const colJobs = jobsInColumn(jobs, col.status)
          return (
            <div key={col.status} className="pipeline-column">
              <h3>{col.label} ({colJobs.length})</h3>
              {colJobs.map((job) => (
                <div key={job.id} className="pipeline-card">
                  <div className="company">{job.company}</div>
                  <div className="title">{job.title}</div>
                  <select
                    style={{ marginTop: 8, width: '100%', fontSize: 11 }}
                    value={job.status}
                    onChange={(e) => moveJob(job.id, e.target.value as JobStatus)}
                  >
                    {COLUMNS.map((c) => (
                      <option key={c.status} value={c.status}>{c.label}</option>
                    ))}
                    {/* Its own option: a follow-up card lives in the Applied
                        column, and without this the select would render
                        "Applied" for a job whose status is follow_up. */}
                    <option value="follow_up">Follow Up</option>
                    <option value="offer">Offer</option>
                    <option value="rejected">Rejected</option>
                    <option value="withdrawn">Withdrawn</option>
                  </select>
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
