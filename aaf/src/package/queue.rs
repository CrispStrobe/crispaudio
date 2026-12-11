//! One outstanding desktop review or export. A changed review invalidates
//! the previous token. No paths or edit data are accepted from Save.
use super::*;
use std::sync::Mutex;

#[derive(Serialize)]
pub struct Receipt<S> {
    token: String,
    #[serde(flatten)]
    preview: S,
}

#[derive(Default)]
enum Job<P> {
    #[default]
    Idle,
    Reviewed(String, Box<P>),
    Running(String),
    Cancelling,
    Discarded(String),
}

pub trait Delivery {
    type Summary: Clone;
    fn summary(&self) -> &Self::Summary;
    fn stage(&self, cancelled: impl Fn() -> bool) -> Result<tempfile::TempDir>;
    fn publish(&self, stage: tempfile::TempDir) -> Result<()>;
}

impl Delivery for Plan {
    type Summary = Preview;
    fn summary(&self) -> &Preview {
        self.report()
    }
    fn stage(&self, cancelled: impl Fn() -> bool) -> Result<tempfile::TempDir> {
        self.stage(cancelled)
    }
    fn publish(&self, stage: tempfile::TempDir) -> Result<()> {
        self.publish(stage)
    }
}

pub type Queue = Jobs<Plan>;
pub type Review = Receipt<Preview>;

pub struct Jobs<P>(Mutex<Job<P>>);

impl<P> Default for Jobs<P> {
    fn default() -> Self {
        Self(Mutex::new(Job::Idle))
    }
}

impl Queue {
    pub fn review(&self, plan: Plan) -> Result<Review> {
        self.prepare(String::new(), |_| Ok(plan))
    }
}

impl<P: Delivery> Jobs<P> {
    // Reserve before the first hash pass. The review receives a new token
    // only after all checks pass, so the request id can't authorize a save.
    pub(super) fn prepare(
        &self,
        request: String,
        build: impl FnOnce(&dyn Fn() -> bool) -> Result<P>,
    ) -> Result<Receipt<P::Summary>> {
        self.reserve(request)?;
        let result = build(&|| self.cancelled());
        let mut job = self.0.lock().map_err(|_| invalid())?;
        if matches!(std::mem::take(&mut *job), Job::Cancelling) {
            return Err(ErrorKind::Interrupted.into());
        }
        let plan = result?;
        let token = uuid::Uuid::new_v4().to_string();
        let preview = plan.summary().clone();
        *job = Job::Reviewed(token.clone(), Box::new(plan));
        Ok(Receipt { token, preview })
    }

    pub fn export(&self, token: &str) -> Result<()> {
        let plan = self.start(token)?;
        let staged = plan.stage(|| self.cancelled());
        self.finish(&plan, staged)
    }

    fn start(&self, token: &str) -> Result<Box<P>> {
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

    fn finish(&self, plan: &P, staged: Result<tempfile::TempDir>) -> Result<()> {
        self.commit(staged, |stage| plan.publish(stage))
    }
}

impl<P> Jobs<P> {
    pub(super) fn reserve(&self, request: String) -> Result<()> {
        let mut job = self.0.lock().map_err(|_| invalid())?;
        if matches!(*job, Job::Running(_) | Job::Cancelling) {
            return Err(ErrorKind::WouldBlock.into());
        }
        *job = Job::Running(request);
        Ok(())
    }

    pub(super) fn cancelled(&self) -> bool {
        !self.0.lock().is_ok_and(|j| matches!(*j, Job::Running(_)))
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

    // Serialize the last cancellation check and the single atomic rename.
    // Once cancel() succeeds the package can no longer become visible.
    pub(super) fn commit<T, U>(
        &self,
        staged: Result<T>,
        publish: impl FnOnce(T) -> Result<U>,
    ) -> Result<U> {
        let mut job = self.0.lock().map_err(|_| invalid())?;
        match std::mem::take(&mut *job) {
            Job::Cancelling => Err(ErrorKind::Interrupted.into()),
            Job::Running(_) => publish(staged?),
            _ => Err(invalid()),
        }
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
