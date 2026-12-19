use chrono::{DateTime, Utc};
use engineer_core::config::GitHubProject;
use engineer_core::state::GitHubAssignee;
use serde::{de::DeserializeOwned, Deserialize};

use crate::github::{gh_api, IssueContent, IssueNameField};

const PROJECT_TITLE: &str = r#"
query($owner: String!, $number: Int!) {
  organization(login: $owner) {
    projectV2(number: $number) { title }
  }
}
"#;

const PROJECT_ISSUES: &str = r#"
query($owner: String!, $number: Int!, $endCursor: String) {
  organization(login: $owner) {
    projectV2(number: $number) {
      items(first: 100, after: $endCursor, archivedStates: [ARCHIVED, NOT_ARCHIVED]) {
        pageInfo { hasNextPage endCursor }
        nodes {
          createdAt
          content {
            __typename
            ... on Issue {
              fullDatabaseId title body url updatedAt
              state
              issueType { name }
              assignees(first: 10) { nodes { login avatarUrl } }
            }
          }
        }
      }
    }
  }
}
"#;

#[derive(Deserialize)]
struct Response<T> {
    data: Option<ProjectData<T>>,
    #[serde(default)]
    errors: Vec<GraphqlError>,
}

#[derive(Deserialize)]
struct GraphqlError {
    message: String,
}

#[derive(Deserialize)]
struct ProjectData<T> {
    organization: Option<Organization<T>>,
}

#[derive(Deserialize)]
struct Organization<T> {
    #[serde(rename = "projectV2")]
    project: Option<T>,
}

impl<T> Response<T> {
    fn project(self) -> Result<T, String> {
        if let Some(error) = self.errors.into_iter().next() {
            return Err(error.message);
        }
        self.data
            .and_then(|data| data.organization)
            .and_then(|organization| organization.project)
            .ok_or_else(|| "GitHub Project is missing or inaccessible".to_string())
    }
}

#[derive(Deserialize)]
struct ProjectTitle {
    title: String,
}

#[derive(Deserialize)]
struct ProjectItems {
    items: ProjectItemNodes,
}

#[derive(Deserialize)]
struct ProjectItemNodes {
    nodes: Vec<Option<ProjectItem>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectItem {
    created_at: DateTime<Utc>,
    content: Option<ProjectItemContent>,
}

#[derive(Deserialize)]
struct NamedNode {
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct AssigneeNodes {
    #[serde(default)]
    nodes: Vec<Option<GitHubAssignee>>,
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum ProjectItemContent {
    Issue {
        #[serde(rename = "fullDatabaseId")]
        id: DatabaseId,
        title: String,
        body: Option<String>,
        url: String,
        #[serde(rename = "updatedAt")]
        updated_at: Option<DateTime<Utc>>,
        #[serde(default)]
        state: Option<String>,
        #[serde(default, rename = "issueType")]
        issue_type: Option<NamedNode>,
        #[serde(default)]
        assignees: Option<AssigneeNodes>,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum DatabaseId {
    Number(u64),
    Text(String),
}

impl DatabaseId {
    fn value(self) -> Result<u64, String> {
        match self {
            Self::Number(id) => Ok(id),
            Self::Text(id) => id
                .parse()
                .map_err(|_| "Invalid GitHub issue ID".to_string()),
        }
    }
}

pub fn project_slug(input: &str) -> Option<(String, i32)> {
    let path = input.trim().strip_prefix("https://github.com/orgs/")?;
    let path = path.split(['?', '#']).next()?.trim_end_matches('/');
    let mut parts = path.split('/');
    let organization = parts.next()?;
    if !super::github::valid_owner(organization) || parts.next()? != "projects" {
        return None;
    }
    let number = project_number(parts.next()?)?;
    if let Some(suffix) = parts.next() {
        if suffix != "views" || project_number(parts.next()?).is_none() || parts.next().is_some() {
            return None;
        }
    }
    Some((organization.to_ascii_lowercase(), number))
}

fn project_number(input: &str) -> Option<i32> {
    if !input.bytes().all(|character| character.is_ascii_digit()) {
        return None;
    }
    input.parse::<i32>().ok().filter(|number| *number > 0)
}

async fn query<T: DeserializeOwned>(
    organization: &str,
    number: i32,
    query: &str,
    options: &[&str],
) -> Result<T, String> {
    let owner = format!("owner={organization}");
    let number = format!("number={number}");
    let query = format!("query={query}");
    let mut args = vec!["graphql", "-f", &query, "-f", &owner, "-F", &number];
    args.extend_from_slice(options);
    gh_api(&args).await
}

pub async fn title(organization: &str, number: i32) -> Result<String, String> {
    let response: Response<ProjectTitle> = query(organization, number, PROJECT_TITLE, &[]).await?;
    Ok(response.project()?.title)
}

pub async fn issues(project: &GitHubProject) -> Result<Vec<IssueContent>, String> {
    let pages: Vec<Response<ProjectItems>> = query(
        &project.organization,
        project.number,
        PROJECT_ISSUES,
        &["--paginate", "--slurp"],
    )
    .await?;
    let mut issues = Vec::new();
    for page in pages {
        for item in page.project()?.items.nodes.into_iter().flatten() {
            if item.created_at.timestamp() < project.connected_at.timestamp() {
                continue;
            }
            if let Some(ProjectItemContent::Issue {
                id,
                title,
                body,
                url,
                updated_at,
                state,
                issue_type,
                assignees,
            }) = item.content
            {
                issues.push(IssueContent {
                    id: id.value()?,
                    title,
                    body,
                    html_url: url,
                    updated_at,
                    state,
                    issue_type: issue_type
                        .and_then(|issue_type| issue_type.name)
                        .map(IssueNameField::Name),
                    assignees: assignees
                        .map(|nodes| nodes.nodes.into_iter().flatten().collect())
                        .unwrap_or_default(),
                });
            }
        }
    }
    Ok(issues)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_issue_metadata() {
        let item: ProjectItem = serde_json::from_value(serde_json::json!({
            "createdAt": "2026-12-01T00:00:00Z",
            "content": {
                "__typename": "Issue",
                "fullDatabaseId": "123",
                "title": "Fix login",
                "body": "Steps",
                "url": "https://github.com/acme/app/issues/42",
                "updatedAt": "2026-12-02T00:00:00Z",
                "state": "OPEN",
                "issueType": { "name": "Bug" },
                "assignees": { "nodes": [{ "login": "octocat", "avatarUrl": "https://example.com/a.png" }] }
            }
        }))
        .unwrap();
        match item.content.unwrap() {
            ProjectItemContent::Issue {
                issue_type,
                assignees,
                state,
                ..
            } => {
                assert_eq!(state.as_deref(), Some("OPEN"));
                assert_eq!(issue_type.and_then(|t| t.name).as_deref(), Some("Bug"));
                let assignees = assignees.unwrap().nodes;
                assert_eq!(assignees[0].as_ref().unwrap().login, "octocat");
                assert_eq!(
                    assignees[0].as_ref().unwrap().avatar_url.as_deref(),
                    Some("https://example.com/a.png")
                );
            }
            ProjectItemContent::Other => panic!("expected issue"),
        }
    }

    #[test]
    fn accepts_organization_project_and_view_links() {
        assert_eq!(
            project_slug("https://github.com/orgs/My-Org/projects/12/views/3?filterQuery=test"),
            Some(("my-org".to_string(), 12))
        );
        for invalid in [
            "https://github.com/users/my-org/projects/12",
            "https://github.com/orgs/my-org/projects/0",
            "https://github.com/orgs/my-org/projects/12/items",
            "https://example.com/orgs/my-org/projects/12",
        ] {
            assert!(project_slug(invalid).is_none());
        }
    }
}
