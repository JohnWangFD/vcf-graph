use std::f64::consts::PI;

#[derive(Clone, Copy)]
pub struct Vec2 {
    pub x: f64,
    pub y: f64,
}

impl Vec2 {
    pub fn new(x: f64, y: f64) -> Self { Self { x, y } }
    pub fn zero() -> Self { Self { x: 0.0, y: 0.0 } }
    pub fn add(&self, o: &Vec2) -> Self { Self { x: self.x + o.x, y: self.y + o.y } }
    pub fn sub(&self, o: &Vec2) -> Self { Self { x: self.x - o.x, y: self.y - o.y } }
    pub fn scale(&self, s: f64) -> Self { Self { x: self.x * s, y: self.y * s } }
    pub fn len(&self) -> f64 { (self.x * self.x + self.y * self.y).sqrt() }
    pub fn normalize(&self) -> Self {
        let l = self.len();
        if l < 1e-10 { Self::zero() } else { Self { x: self.x / l, y: self.y / l } }
    }
}

// Quadtree for Barnes-Hut
#[derive(Clone)]
struct QuadNode {
    center: Vec2,
    size: f64,
    mass: f64,
    com: Vec2, // center of mass
    body: Option<usize>, // index into positions array, if leaf with single body
    children: Option<Box<[QuadNode; 4]>>,
}

impl QuadNode {
    fn new(center: Vec2, size: f64) -> Self {
        Self {
            center,
            size,
            mass: 0.0,
            com: Vec2::zero(),
            body: None,
            children: None,
        }
    }

    fn insert(&mut self, idx: usize, pos: &Vec2, positions: &[Vec2]) {
        if self.mass == 0.0 {
            self.mass = 1.0;
            self.com = *pos;
            self.body = Some(idx);
            return;
        }

        // If this is a leaf with a body, subdivide
        if self.children.is_none() && self.body.is_some() {
            let old_idx = self.body.take().unwrap();
            let old_pos = positions[old_idx];
            self.subdivide();
            // re-insert old
            let child_idx = self.child_index(&old_pos);
            self.children.as_mut().unwrap()[child_idx].insert(old_idx, &old_pos, positions);
        }

        // Update center of mass
        self.com = Vec2::new(
            (self.com.x * (self.mass - 1.0) + pos.x) / self.mass,
            (self.com.y * (self.mass - 1.0) + pos.y) / self.mass,
        );
        self.mass += 1.0;

        if self.children.is_some() {
            let ci = self.child_index(pos);
            self.children.as_mut().unwrap()[ci].insert(idx, pos, positions);
        } else {
            // shouldn't happen, but handle
            self.body = Some(idx);
        }
    }

    fn subdivide(&mut self) {
        let hs = self.size / 2.0;
        let c = self.center;
        let children = [
            QuadNode::new(Vec2::new(c.x - hs / 2.0, c.y - hs / 2.0), hs),
            QuadNode::new(Vec2::new(c.x + hs / 2.0, c.y - hs / 2.0), hs),
            QuadNode::new(Vec2::new(c.x - hs / 2.0, c.y + hs / 2.0), hs),
            QuadNode::new(Vec2::new(c.x + hs / 2.0, c.y + hs / 2.0), hs),
        ];
        self.children = Some(Box::new(children));
    }

    fn child_index(&self, pos: &Vec2) -> usize {
        let c = self.center;
        if pos.x < c.x {
            if pos.y < c.y { 0 } else { 2 }
        } else {
            if pos.y < c.y { 1 } else { 3 }
        }
    }

    fn force_on(&self, idx: usize, pos: &Vec2, theta: f64, repulsion: f64) -> Vec2 {
        if self.mass == 0.0 { return Vec2::zero(); }
        if let Some(b) = self.body {
            if b == idx { return Vec2::zero(); }
        }

        let d = self.com.sub(pos);
        let dist = d.len().max(1.0);

        // If far enough, treat as single mass
        if self.size / dist < theta || self.children.is_none() {
            // Repulsion: push away from center of mass
            let force = repulsion * self.mass / (dist * dist);
            let dir = pos.sub(&self.com).normalize();
            return dir.scale(force);
        }

        // Otherwise recurse into children
        let mut total = Vec2::zero();
        if let Some(children) = &self.children {
            for child in children.iter() {
                total = total.add(&child.force_on(idx, pos, theta, repulsion));
            }
        }
        total
    }
}

pub fn barnes_hut_layout(
    n: usize,
    edges: &[(usize, usize, f64, f64)], // (a,b,ideal_length,attraction)
    iterations: usize,
    repulsion: f64,
    theta: f64,
) -> Vec<Vec2> {
    // Initialize positions in a circle
    let mut positions: Vec<Vec2> = (0..n)
        .map(|i| {
            let angle = 2.0 * PI * (i as f64) / (n as f64);
            let r = (n as f64).sqrt() * 10.0;
            Vec2::new(r * angle.cos(), r * angle.sin())
        })
        .collect();

    let mut velocities: Vec<Vec2> = vec![Vec2::zero(); n];

    for _iter in 0..iterations {
        // Compute center and size for quadtree
        let mut min_x = f64::MAX;
        let mut max_x = f64::MIN;
        let mut min_y = f64::MAX;
        let mut max_y = f64::MIN;
        for p in &positions {
            min_x = min_x.min(p.x);
            max_x = max_x.max(p.x);
            min_y = min_y.min(p.y);
            max_y = max_y.max(p.y);
        }
        let center = Vec2::new((min_x + max_x) / 2.0, (min_y + max_y) / 2.0);
        let size = (max_x - min_x).max(max_y - min_y).max(1.0) * 1.1;

        // Build quadtree
        let mut root = QuadNode::new(center, size);
        for i in 0..n {
            root.insert(i, &positions[i], &positions);
        }

        // Compute forces
        let mut forces: Vec<Vec2> = vec![Vec2::zero(); n];

        // Repulsion (Barnes-Hut)
        for i in 0..n {
            forces[i] = forces[i].add(&root.force_on(i, &positions[i], theta, repulsion));
        }

        // Attraction along edges
        for &(a, b, ideal_length, attraction) in edges {
            let d = positions[b].sub(&positions[a]);
            let dist = d.len().max(1.0);
            let force_mag = attraction * (dist - ideal_length);
            let dir = d.normalize();
            forces[a] = forces[a].add(&dir.scale(force_mag));
            forces[b] = forces[b].sub(&dir.scale(force_mag));
        }

        // Update velocities and positions
        let damping = 0.85;
        for i in 0..n {
            velocities[i] = velocities[i].add(&forces[i]).scale(damping);
            // Limit velocity
            let vlen = velocities[i].len();
            if vlen > 50.0 {
                velocities[i] = velocities[i].scale(50.0 / vlen);
            }
            positions[i] = positions[i].add(&velocities[i]);
        }
    }

    positions
}
