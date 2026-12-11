//! One outstanding desktop review or export. A changed review invalidates
//! the previous token. No paths or edit data are accepted from Save.
use super::*;
use std::sync::Mutex;

#[derive(Serialize)]
pub struct Review {
    token: String,
    #[serde(flatten)]
    preview: Preview,
}

#[derive(Default)]
enum Job {
    #[default]
    Idle,
    Reviewed(String, Box<Plan>),
    Running(String),
    Cancelling,
    Discarded(String),
}

#[derive(Default)]
pub struct Queue(Mutex<Job>);

impl Queue {
    pub fn review(&self, plan: Plan) -> Result<Review> {
        let token = uuid::Uuid::new_v4().to_string();
        let mut job = self.0.lock().map_err(|_| invalid())?;
        if matches!(*job, Job::Running(_) | Job::Cancelling) {
            return Err(ErrorKind::WouldBlock.into());
        }
        let preview = plan.preview.clone();
        *job = Job::Reviewed(token.clone(), Box::new(plan));
        Ok(Review { token, preview })
    }

    pub fn cancel(&self, token: &str) -> bool {
        let Ok(mut job) = self.0.lock() else {
            return false;
        };
        *job = match &*job {
            // Cancellation may arrive just before the export worker starts.
            Job::Reviewed(id, _) if id == token => Job::Discarded(id.clone()),
            Job::Running(id) if id == token => Job::Cancelling,
            _ => return false,
        };
        true
    }

    pub fn export(&self, token: &str) -> Result<()> {
        let plan = self.start(token)?;
        let staged = plan.stage(|| !self.0.lock().is_ok_and(|j| matches!(*j, Job::Running(_))));
        self.finish(&plan, staged)
    }

    fn start(&self, token: &str) -> Result<Box<Plan>> {
        let mut job = self.0.lock().map_err(|_| invalid())?;
        match &*job {
            Job::Discarded(id) if id == token => return Err(ErrorKind::Interrupted.into()),
            Job::Reviewed(id, _) if id == token => {}
            _ => return Err(invalid()),
        }
        let Job::Reviewed(_, plan) = std::mem::replace(&mut *job, Job::Running(token.into()))
        else {
            return Err(invalid());
        };
        Ok(plan)
    }

    fn finish(&self, plan: &Plan, staged: Result<tempfile::TempDir>) -> Result<()> {
        // Serialize the last cancellation check and the single atomic rename.
        // Once cancel() succeeds the package can no longer become visible.
        let mut job = self.0.lock().map_err(|_| invalid())?;
        if matches!(std::mem::take(&mut *job), Job::Cancelling) {
            return Err(ErrorKind::Interrupted.into());
        }
        plan.publish(staged?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::package::tests::Fixture;

    #[test]
    fn cancellation_after_readback_wins_before_publication() {
        let f = Fixture::new();
        let queue = Queue::default();
        let review = queue.review(f.plan(1).unwrap()).unwrap();
        let plan = queue.start(&review.token).unwrap();
        assert!(queue.review(f.plan(2).unwrap()).is_err());
        assert!(queue.start(&review.token).is_err());
        let stage = plan.stage(|| false).unwrap();
        assert!(!queue.cancel("other"));
        assert!(queue.cancel(&review.token));
        assert_eq!(
            queue.finish(&plan, Ok(stage)).unwrap_err().kind(),
            ErrorKind::Interrupted
        );
        f.assert_clean();
        assert!(queue.review(f.plan(0).unwrap()).is_ok());
    }
}
