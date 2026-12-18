import { createContext, useContext, useState, type CSSProperties } from 'react';
import { projectInitials } from '../shared/appearance';
import type { Project } from '../shared/types';

export function ProjectBadge({ project }: { project: Project }) {
  const [failedLogo, setFailedLogo] = useState<string>();
  const logo = '/api/projects/' + project.id + '/logo?v=' + encodeURIComponent(project.logo_version);
  if (project.has_logo && logo !== failedLogo) {
    return (
      <img
        className="project-badge"
        alt=""
        src={logo}
        onError={() => setFailedLogo(logo)}
      />
    );
  }
  return (
    <span
      className="project-badge"
      aria-hidden="true"
      style={
        project.brand_colour ? { backgroundColor: project.brand_colour, color: 'white' } : undefined
      }
    >
      {projectInitials(project.name)}
    </span>
  );
}

// Activity rows carry a project ID and name. Reuse the viewer's project list for their colours.
export const ProjectColours = createContext<ReadonlyMap<number, string | null>>(new Map());

export function ProjectChip({ id, name }: { id: number | null; name: string }) {
  const colours = useContext(ProjectColours);
  if (id == null) return <>{name}</>;
  const colour = colours.get(id) || 'var(--action)';
  return (
    <span className="project-chip" style={{ '--chip-colour': colour } as CSSProperties}>
      {name}
    </span>
  );
}
