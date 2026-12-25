//! The example in the docs is what people copy first, so it has to work.

use engineer_icm::model::WorkflowDef;
use engineer_icm::validate_workflow;

const EXAMPLE: &str = include_str!("../../../docs/icm/example-workflow.yaml");

#[test]
fn the_documented_example_can_be_published_as_it_is() {
    let workflow: WorkflowDef = serde_yaml::from_str(EXAMPLE).expect("a readable workflow");

    let issues = validate_workflow(&workflow, |_| false);

    assert_eq!(issues, []);
}
