"""Ask a trusted provider's own decision function for tentative groups. No queue access."""
import json
import runpy
import sys
import time


def request(factory, item, skew):
    # Rebase the remote timestamp onto this process's clock, preserving the submitted age.
    return factory(ticket=item["ticket"], parent=0, cores=item["cores"], mem=item["mem_gb"],
                   gpu=item["gpu_slots"], exclusive=item["exclusive"], manual=item.get("manual") is True,
                   held=0, pid=0, since=item["since"] + skew, kind=item["class"], label="",
                   priority=item["priority"])


def groups(policy, data, now):
    remaining = [request(policy["Job"], row, now - data["sample"]) for row in data["waiting"]]
    result = []
    while remaining:
        admitted = {}
        for candidate in remaining:
            others = [job for job in remaining if job != candidate and job.ticket not in admitted]
            # CPU capacity is known. The API does not expose future free RAM or GPU slot limits.
            _, reason = policy["decision"](candidate, admitted, others, data["cores"], None, 0, "")
            if not reason:
                admitted[candidate.ticket] = candidate
        if not admitted:
            return None
        result.append(list(admitted))
        remaining = [job for job in remaining if job.ticket not in admitted]
    return result


if __name__ == "__main__":
    print(json.dumps(groups(runpy.run_path(sys.argv[1]), json.load(sys.stdin), int(time.time()))))
