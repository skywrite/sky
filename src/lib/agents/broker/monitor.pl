# Run by the host through SmolVM's exec channel as root. No agent binaries,
# filenames, command arguments, payloads, or guest-supplied configuration.
use strict;
use warnings;
use Socket qw(AF_INET AF_INET6 inet_ntop);
$| = 1;
my (%previous, $sequence);
while (1) {
    my (%remote, %seen);
    my $budget = 256;
    my $lost = 0;
    for my $type ('tcp','tcp6','udp','udp6') {
        open my $net, '<', "/proc/net/$type" or next;
        my $rows = 0;
        while (<$net>) {
            if (++$rows > 8192) { $lost++; last; }
            my @r = split;
            next unless $r[9] && $r[2] =~ /^([0-9A-F]+):([0-9A-F]+)$/;
            my ($raw,$port) = ($1,hex($2));
            next unless $port;
            my $addr = inet_ntop(length($raw)==8 ? AF_INET : AF_INET6,
                                 pack('V*',unpack('N*',pack('H*',$raw))));
            $remote{$r[9]} = "$type $addr:$port" if $addr;
        }
    }
    my $scans = 0;
    for my $dir (glob '/proc/[0-9]*') {
        last if $scans>32768;
        next unless $dir =~ /^\/proc\/(\d+)$/;
        my $pid = $1;
        open my $stat, '<', "$dir/stat" or next;
        my $row = <$stat>;
        next unless defined($row) && $row =~ /^\d+ \((.*)\) \S (\d+) (.+)$/;
        my ($name,$parent,$rest) = ($1,$2,$3);
        $name =~ s/[^a-zA-Z0-9_. +-]/?/g;
        my $tick = (split ' ', $rest)[17] // 0;
        open my $status, '<', "$dir/status" or next;
        my ($uid) = map { /^Uid:\s+(\d+)/ } <$status>;
        next unless defined $uid;
        my $label = "$pid $parent $uid $tick $name";
        $seen{$label}=1;
        next unless %remote;
        opendir my $fds, "$dir/fd" or next;
        while (my $fd = readdir $fds) {
            if (++$scans > 32768) { $lost++; last; }
            next unless $fd =~ /^\d+$/;
            my $link = readlink "$dir/fd/$fd";
            next unless $link && $link =~ /^socket:\[(\d+)\]$/ && $remote{$1};
            $seen{"$label | $remote{$1}"}=1;
        }
    }
    for my $line (sort keys %seen) {
        next if $previous{$line};
        if ($budget-- > 0) { print "+$line\n"; } else { $lost++ }
    }
    %previous=%seen;
    print '@', ++$sequence, " $lost\n";
    sleep 1;
}
