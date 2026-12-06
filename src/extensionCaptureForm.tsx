import type { FormEvent } from 'react';
import type { CapturedPost } from '../shared/extension-capture';

export interface CaptureProject {
  id: number;
  name: string;
}

export interface CaptureResult {
  project: CaptureProject;
  duplicate: boolean;
}

export function Capture({
  post,
  projects,
  result,
  busy,
  save,
}: {
  post: CapturedPost | null;
  projects: CaptureProject[];
  result?: CaptureResult;
  busy: boolean;
  save: (event: FormEvent<HTMLFormElement>) => void;
}) {
  if (result)
    return (
      <>
        <p role="status">
          {result.duplicate ? 'This post is already in' : 'Post saved to'} {result.project.name}.
        </p>
        <a className="button primary" href={`#projects/${result.project.id}/signals`}>
          Open Signals
        </a>
      </>
    );
  if (!post || !projects.length)
    return (
      <>
        <p>
          {post
            ? 'You have no projects available for this capture.'
            : 'This capture is missing or expired. Use Send to Innovista on the job posting again.'}
        </p>
        <a className="button" href="#projects">
          Open workspace
        </a>
      </>
    );
  return (
    <form className="extension-capture-form" onSubmit={save}>
      <p>Review the URL and text before saving a public job post to your project.</p>
      <label>
        Project
        <select name="project" required defaultValue={projects.length === 1 ? projects[0].id : ''}>
          <option value="" disabled>
            Choose a project
          </option>
          {projects.map(({ id, name }) => (
            <option value={id} key={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Post URL
        <input name="url" type="url" required maxLength={2000} defaultValue={post.url} />
      </label>
      <label>
        Title
        <input name="title" required maxLength={500} defaultValue={post.title} />
      </label>
      <label>
        Post text
        <textarea name="text" rows={10} required maxLength={20000} defaultValue={post.text} />
      </label>
      <div className="form-actions">
        <button className="button primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save post'}
        </button>
        <a href="#projects" className="button">
          Cancel
        </a>
      </div>
    </form>
  );
}
