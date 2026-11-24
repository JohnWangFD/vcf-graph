use std::collections::HashMap;

#[derive(Clone)]
struct Graph {
    n: usize,
    adj: Vec<HashMap<usize, f64>>,
    self_loop: Vec<f64>,
    strength: Vec<f64>,
    total: f64, // sum of strengths (2m)
}

impl Graph {
    fn new(n: usize) -> Self {
        Self { n, adj: vec![HashMap::new(); n], self_loop: vec![0.0; n], strength: vec![0.0; n], total: 0.0 }
    }
    fn add_edge(&mut self, a: usize, b: usize, w: f64) {
        if a == b {
            self.self_loop[a] += w;
            self.strength[a] += 2.0 * w;
            self.total += 2.0 * w;
            return;
        }
        *self.adj[a].entry(b).or_insert(0.0) += w;
        *self.adj[b].entry(a).or_insert(0.0) += w;
        self.strength[a] += w;
        self.strength[b] += w;
        self.total += 2.0 * w;
    }
}

fn local_moving(g: &Graph, resolution: f64, community: &mut Vec<usize>) -> bool {
    let n = g.n;
    let mut comm_tot: HashMap<usize, f64> = HashMap::new();
    for i in 0..n { *comm_tot.entry(community[i]).or_insert(0.0) += g.strength[i]; }
    let mut improved_any = false;
    let mut improved = true;
    let mut passes = 0;
    while improved && passes < 50 {
        improved = false;
        passes += 1;
        for i in 0..n {
            let ci = community[i];
            let ki = g.strength[i];
            if ki == 0.0 { continue; }
            // weight from i to each neighboring community
            let mut nbr_comm: HashMap<usize, f64> = HashMap::new();
            for (&j, &w) in &g.adj[i] {
                *nbr_comm.entry(community[j]).or_insert(0.0) += w;
            }
            let ki_ci = nbr_comm.get(&ci).copied().unwrap_or(0.0) + g.self_loop[i];
            let tot_ci = comm_tot.get(&ci).copied().unwrap_or(0.0);
            // remove i
            *comm_tot.entry(ci).or_insert(0.0) -= ki;
            let mut best = ci;
            let mut best_gain = ki_ci - (tot_ci - ki) * ki * resolution / g.total;
            for (&c, &k_i_c) in &nbr_comm {
                let tot_c = if c == ci { comm_tot.get(&c).copied().unwrap_or(0.0) } else { comm_tot.get(&c).copied().unwrap_or(0.0) };
                let gain = k_i_c - tot_c * ki * resolution / g.total;
                if gain > best_gain + 1e-12 {
                    best_gain = gain;
                    best = c;
                }
            }
            *comm_tot.entry(best).or_insert(0.0) += ki;
            community[i] = best;
            if best != ci { improved = true; improved_any = true; }
        }
    }
    improved_any
}

fn refine(g: &Graph, resolution: f64, base: &[usize]) -> Vec<usize> {
    // Refinement: split each community into well-connected subcommunities
    let mut refined: Vec<usize> = (0..g.n).collect();
    let mut next_id = g.n;
    let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..g.n { groups.entry(base[i]).or_default().push(i); }
    for (_c, nodes) in groups {
        if nodes.len() <= 1 { continue; }
        let mut local_comm: Vec<usize> = (0..nodes.len()).collect();
        let mut map: HashMap<usize, usize> = HashMap::new();
        for (li, &gi) in nodes.iter().enumerate() { map.insert(gi, li); }
        // build subgraph
        let mut sub = Graph::new(nodes.len());
        for (li, &gi) in nodes.iter().enumerate() {
            for (&gj, &w) in &g.adj[gi] {
                if let Some(&lj) = map.get(&gj) { sub.add_edge(li, lj, w); }
            }
            if g.self_loop[gi] > 0.0 { sub.add_edge(li, li, g.self_loop[gi]); }
        }
        local_moving(&sub, resolution, &mut local_comm);
        // compact local communities
        let mut lmap: HashMap<usize, usize> = HashMap::new();
        let mut lnext = 0usize;
        for li in 0..nodes.len() {
            let lc = local_comm[li];
            let id = *lmap.entry(lc).or_insert_with(|| { let v=next_id+lnext; lnext+=1; v });
            refined[nodes[li]] = id;
        }
        next_id += lnext;
    }
    refined
}

fn aggregate(g: &Graph, community: &[usize]) -> (Graph, Vec<usize>) {
    let mut map: HashMap<usize, usize> = HashMap::new();
    let mut next = 0usize;
    let mut labels: Vec<usize> = Vec::with_capacity(g.n);
    for i in 0..g.n {
        let c = community[i];
        let id = *map.entry(c).or_insert_with(|| { let v=next; next+=1; v });
        labels.push(id);
    }
    let mut ng = Graph::new(next);
    for i in 0..g.n {
        let ci = labels[i];
        for (&j, &w) in &g.adj[i] {
            if i <= j {
                let cj = labels[j];
                ng.add_edge(ci, cj, w);
            }
        }
        if g.self_loop[i] > 0.0 { ng.add_edge(ci, ci, g.self_loop[i]); }
    }
    (ng, labels)
}

/// Leiden community detection for undirected weighted graphs.
/// Returns community id for each input node, compacted to 0..k-1.
pub fn leiden(n: usize, edges: &[(usize, usize, f64)], resolution: f64) -> Vec<usize> {
    if n == 0 { return vec![]; }
    let mut g = Graph::new(n);
    for &(a, b, w) in edges {
        if a < n && b < n { g.add_edge(a, b, if w <= 0.0 { 1.0 } else { w }); }
    }
    if g.total <= 0.0 { return (0..n).collect(); }

    let mut membership: Vec<usize> = (0..n).collect();
    let mut level = 0;
    while level < 30 {
        let mut comm: Vec<usize> = (0..g.n).collect();
        let moved = local_moving(&g, resolution, &mut comm);
        let refined = refine(&g, resolution, &comm);
        // aggregate using refined communities
        let (ng, labels) = aggregate(&g, &refined);
        // lift membership: membership[v] = labels[membership[v]]
        for m in membership.iter_mut() { *m = labels[*m]; }
        let changed = ng.n < g.n;
        g = ng;
        level += 1;
        if !moved && !changed { break; }
        if g.n <= 1 { break; }
    }
    // compact
    let mut map: HashMap<usize, usize> = HashMap::new();
    let mut next = 0usize;
    let mut out = vec![0usize; n];
    for i in 0..n {
        let c = membership[i];
        let id = *map.entry(c).or_insert_with(|| { let v=next; next+=1; v });
        out[i] = id;
    }
    out
}
